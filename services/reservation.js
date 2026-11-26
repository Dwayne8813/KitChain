import { Op, fn, col } from "sequelize";
import { sequelize, Customer, DiningTable, Reservation } from "../models/index.js";
import { writeAudit } from "../utils/audit.js";

/** Service opening hours and booking rules (times are minutes from midnight). */
export const OPENING_MINUTES = 10 * 60; // 10:00
export const CLOSING_MINUTES = 22 * 60; // 22:00
export const STAY_MINUTES = 90;
export const LAST_SLOT_MINUTES = CLOSING_MINUTES - STAY_MINUTES; // 20:30

export const ACTIVE_STATUSES = ["pending", "confirmed", "seated"];
export const STATUSES = [...ACTIVE_STATUSES, "completed", "cancelled", "no_show"];

/** The only status changes the system allows. Terminal states have no exits. */
export const STATUS_TRANSITIONS = Object.freeze({
  pending: ["confirmed", "cancelled"],
  confirmed: ["seated", "no_show", "cancelled"],
  seated: ["completed"],
  completed: [],
  cancelled: [],
  no_show: []
});

export function normalizePhone(value) {
  return String(value ?? "").replace(/\D/g, "");
}

export function parseTime(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.getHours() * 60 + value.getMinutes();
  }
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] || 0);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return hours * 60 + minutes;
}

export function formatTime(minutes) {
  const safe = Math.max(0, Math.floor(Number(minutes) || 0));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

export function isValidDateString(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

export function reservationWindow(time, durationMinutes = STAY_MINUTES) {
  const start = parseTime(time);
  const duration = Number(durationMinutes);
  if (start === null || !Number.isInteger(duration) || duration <= 0) {
    throw new Error("Invalid reservation time.");
  }
  return { start, end: start + duration };
}

function timesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function cleanNotes(notes) {
  const value = String(notes ?? "").trim();
  return value ? value.slice(0, 1000) : null;
}

/**
 * Validate all client input for a booking. Duration is deliberately fixed at 90
 * minutes: callers (including staff forms) cannot request arbitrary stays.
 */
export function validateBooking({ date, time, partySize, durationMinutes = STAY_MINUTES, now = new Date() } = {}) {
  const dateString = String(date ?? "").trim();
  if (!isValidDateString(dateString)) throw new Error("Choose a valid reservation date.");

  const start = parseTime(time);
  if (start === null) throw new Error("Choose a valid reservation time.");
  if (Number(durationMinutes) !== STAY_MINUTES) throw new Error("Reservations are 90 minutes long.");
  if (start < OPENING_MINUTES || start > LAST_SLOT_MINUTES || start + STAY_MINUTES > CLOSING_MINUTES) {
    throw new Error(
      `Reservations run from ${formatTime(OPENING_MINUTES)} to ${formatTime(CLOSING_MINUTES)}; ` +
        `the last seating is ${formatTime(LAST_SLOT_MINUTES)}.`
    );
  }

  const size = Number(partySize);
  if (!Number.isInteger(size) || size < 1 || size > 20) {
    throw new Error("Party size must be between 1 and 20.");
  }

  const [year, month, day] = dateString.split("-").map(Number);
  const startsAt = new Date(year, month - 1, day, Math.floor(start / 60), start % 60, 0, 0);
  if (startsAt.getTime() <= now.getTime()) throw new Error("Choose a future date and time.");

  return {
    date: dateString,
    time: formatTime(start),
    partySize: size,
    durationMinutes: STAY_MINUTES,
    start,
    end: start + STAY_MINUTES,
    startsAt
  };
}

export function canTransition(from, to) {
  return Array.isArray(STATUS_TRANSITIONS[from]) && STATUS_TRANSITIONS[from].includes(to);
}

/**
 * Pick the smallest suitable table with no overlapping active reservation.
 * Candidate table rows are locked FOR UPDATE (in a stable order) and the
 * reservation rows are read with a locking read, so two concurrent bookings
 * cannot take the same table. A transaction is required.
 */
export async function findFreeTable({
  date,
  time,
  partySize,
  durationMinutes = STAY_MINUTES,
  transaction,
  excludeReservationId = null
}) {
  if (!transaction) throw new Error("findFreeTable requires a transaction.");
  const window = reservationWindow(time, durationMinutes);

  const candidates = await DiningTable.findAll({
    where: { status: "available", capacity: { [Op.gte]: Number(partySize) } },
    order: [["capacity", "ASC"], ["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE
  });

  for (const table of candidates) {
    const existing = await Reservation.findAll({
      attributes: ["id", "reservation_time", "duration_minutes"],
      where: {
        table_id: table.id,
        reservation_date: date,
        status: { [Op.in]: ACTIVE_STATUSES },
        ...(excludeReservationId ? { id: { [Op.ne]: Number(excludeReservationId) } } : {})
      },
      order: [["id", "ASC"]],
      transaction,
      lock: transaction.LOCK.SHARED
    });

    const busy = existing.some((row) => {
      const other = reservationWindow(row.reservation_time, row.duration_minutes || STAY_MINUTES);
      return timesOverlap(window.start, window.end, other.start, other.end);
    });
    if (!busy) return table;
  }

  return null;
}

async function findCustomerByPhone(phone, transaction) {
  const normalized = normalizePhone(phone);
  let customer = await Customer.findOne({
    where: { phone: normalized },
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (customer) return customer;

  // Legacy rows may hold formatted numbers; match them on digits only.
  const partial = normalized.slice(-7) || normalized;
  const candidates = await Customer.findAll({
    where: { phone: { [Op.like]: `%${partial}%` } },
    order: [["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  return candidates.find((row) => normalizePhone(row.phone) === normalized) || null;
}

export async function findOrCreateCustomerByPhone({ name, phone, email = null, transaction }) {
  const normalized = normalizePhone(phone);
  if (normalized.length < 7 || normalized.length > 15) {
    throw new Error("Enter a valid phone number (7 to 15 digits).");
  }

  let customer = await findCustomerByPhone(normalized, transaction);
  if (!customer) {
    try {
      customer = await Customer.create(
        {
          name: String(name || "").trim() || "Walk-in",
          phone: normalized,
          email: email || null,
          status: "active"
        },
        { transaction }
      );
    } catch (error) {
      if (error.name !== "SequelizeUniqueConstraintError") throw error;
      customer = await findCustomerByPhone(normalized, transaction);
    }
  }

  const trimmedName = String(name || "").trim();
  if (customer && trimmedName && customer.name !== trimmedName) {
    customer.name = trimmedName;
    await customer.save({ transaction });
  }
  return customer;
}

export async function loadReservationDetails(id, { transaction = null, lock = false } = {}) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;

  const options = { where: { id: numericId } };
  if (transaction) options.transaction = transaction;
  if (transaction && lock) options.lock = transaction.LOCK.UPDATE;

  const reservation = await Reservation.findOne(options);
  if (!reservation) return null;

  const customer = await Customer.findByPk(reservation.customer_id, transaction ? { transaction } : {});
  const table = await DiningTable.findByPk(reservation.table_id, transaction ? { transaction } : {});
  return {
    ...reservation.get({ plain: true }),
    customer: customer ? customer.get({ plain: true }) : null,
    table: table ? table.get({ plain: true }) : null
  };
}

export async function createReservation({
  name,
  phone,
  email = null,
  date,
  time,
  partySize,
  notes = null,
  req = null,
  performedBy = null
}) {
  const booking = validateBooking({ date, time, partySize });

  return sequelize.transaction(async (transaction) => {
    const table = await findFreeTable({
      date: booking.date,
      time: booking.time,
      partySize: booking.partySize,
      transaction
    });
    if (!table) throw new Error("No table is available for that time. Please choose another slot.");

    const customer = await findOrCreateCustomerByPhone({ name, phone, email, transaction });
    const reservation = await Reservation.create(
      {
        customer_id: customer.id,
        table_id: table.id,
        reservation_date: booking.date,
        reservation_time: booking.time,
        party_size: booking.partySize,
        duration_minutes: STAY_MINUTES,
        status: "pending",
        notes: cleanNotes(notes)
      },
      { transaction }
    );

    await writeAudit({
      req,
      userId: performedBy ?? req?.user?.id ?? null,
      action: "RESERVATION_CREATED",
      entityType: "Reservation",
      entityId: reservation.id,
      details: {
        date: booking.date,
        time: booking.time,
        party_size: booking.partySize,
        table_id: table.id,
        phone: customer.phone
      }
    });

    return loadReservationDetails(reservation.id, { transaction });
  });
}

/** Public lookup only succeeds when the id and the digits of the phone match. */
export async function lookupReservation({ id, phone }) {
  const record = await loadReservationDetails(id);
  if (!record || !record.customer) return null;
  const supplied = normalizePhone(phone);
  if (!supplied || normalizePhone(record.customer.phone) !== supplied) return null;
  return record;
}

/**
 * Keep table occupancy in step with reservations. Terminal states release the
 * table only when it is actually occupied; seating marks it occupied.
 */
export async function syncTableStatus(tableId, reservationStatus, transaction, excludeReservationId = null) {
  if (!transaction) throw new Error("syncTableStatus requires a transaction.");
  const table = await DiningTable.findByPk(tableId, {
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (!table) return null;

  if (reservationStatus === "seated") {
    if (table.status !== "occupied") {
      table.status = "occupied";
      await table.save({ transaction });
    }
    return table;
  }

  if (["completed", "cancelled", "no_show"].includes(reservationStatus) && table.status === "occupied") {
    const stillSeated = await Reservation.count({
      where: {
        table_id: tableId,
        status: "seated",
        ...(excludeReservationId ? { id: { [Op.ne]: Number(excludeReservationId) } } : {})
      },
      transaction
    });
    if (stillSeated === 0) {
      table.status = "available";
      await table.save({ transaction });
    }
  }
  return table;
}

export async function cancelReservationByPhone({ id, phone, req = null }) {
  return sequelize.transaction(async (transaction) => {
    const reservation = await loadReservationDetails(id, { transaction, lock: true });
    const supplied = normalizePhone(phone);
    if (
      !reservation ||
      !reservation.customer ||
      !supplied ||
      normalizePhone(reservation.customer.phone) !== supplied
    ) {
      throw new Error("No matching reservation was found for that ID and phone number.");
    }
    if (!["pending", "confirmed"].includes(reservation.status)) {
      throw new Error("Only pending or confirmed reservations can be cancelled online.");
    }

    const previous = reservation.status;
    await Reservation.update(
      { status: "cancelled" },
      { where: { id: reservation.id }, transaction }
    );
    await syncTableStatus(reservation.table_id, "cancelled", transaction, reservation.id);
    await writeAudit({
      req,
      userId: req?.user?.id ?? null,
      action: "RESERVATION_CANCELLED",
      entityType: "Reservation",
      entityId: reservation.id,
      details: { from: previous, to: "cancelled", phone: supplied }
    });
    return loadReservationDetails(reservation.id, { transaction });
  });
}

/** Staff transition: only whitelisted targets and legal state-machine moves. */
export async function changeReservationStatus({ id, status, req = null, performedBy = null }) {
  const next = String(status ?? "").trim();
  if (!STATUSES.includes(next)) throw new Error("Unknown reservation status.");

  return sequelize.transaction(async (transaction) => {
    const reservation = await Reservation.findOne({
      where: { id: Number(id) },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!reservation) throw new Error("Reservation not found.");

    const previous = reservation.status;
    if (!canTransition(previous, next)) {
      throw new Error(`A ${previous} reservation cannot be changed to ${next}.`);
    }

    reservation.status = next;
    await reservation.save({ transaction });
    await syncTableStatus(reservation.table_id, next, transaction, reservation.id);
    await writeAudit({
      req,
      userId: performedBy ?? req?.user?.id ?? null,
      action: "RESERVATION_STATUS_CHANGED",
      entityType: "Reservation",
      entityId: reservation.id,
      details: { from: previous, to: next }
    });
    return loadReservationDetails(reservation.id, { transaction });
  });
}

export async function editReservation({
  id,
  date,
  time,
  partySize,
  notes = null,
  req = null,
  performedBy = null
}) {
  const booking = validateBooking({ date, time, partySize });

  return sequelize.transaction(async (transaction) => {
    const reservation = await Reservation.findOne({
      where: { id: Number(id) },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!reservation) throw new Error("Reservation not found.");
    if (!["pending", "confirmed"].includes(reservation.status)) {
      throw new Error("Only pending or confirmed reservations can be edited.");
    }

    const table = await findFreeTable({
      date: booking.date,
      time: booking.time,
      partySize: booking.partySize,
      transaction,
      excludeReservationId: reservation.id
    });
    if (!table) throw new Error("No table is available for that time. Please choose another slot.");

    const previous = reservation.get({ plain: true });
    reservation.reservation_date = booking.date;
    reservation.reservation_time = booking.time;
    reservation.party_size = booking.partySize;
    reservation.duration_minutes = STAY_MINUTES;
    reservation.table_id = table.id;
    reservation.notes = cleanNotes(notes);
    await reservation.save({ transaction });

    await writeAudit({
      req,
      userId: performedBy ?? req?.user?.id ?? null,
      action: "RESERVATION_UPDATED",
      entityType: "Reservation",
      entityId: reservation.id,
      details: {
        from: { date: previous.reservation_date, time: previous.reservation_time, party_size: previous.party_size },
        to: { date: booking.date, time: booking.time, party_size: booking.partySize, table_id: table.id }
      }
    });
    return loadReservationDetails(reservation.id, { transaction });
  });
}

export async function listReservations({ date = null, query = null, status = null, limit = 250 } = {}) {
  const where = {};
  if (isValidDateString(date)) where.reservation_date = date;
  if (STATUSES.includes(status)) where.status = status;

  const customerInclude = {
    model: Customer,
    as: "customer",
    attributes: ["id", "name", "phone"],
    required: true
  };
  if (query) {
    const term = String(query).trim().slice(0, 100);
    const digits = normalizePhone(term);
    customerInclude.where = {
      [Op.or]: [
        { name: { [Op.substring]: term } },
        { phone: { [Op.substring]: digits || term } },
        { phone: { [Op.substring]: term } }
      ]
    };
  }

  const rows = await Reservation.findAll({
    where,
    include: [
      customerInclude,
      { model: DiningTable, as: "table", attributes: ["id", "table_number", "capacity", "status"] }
    ],
    order: [["reservation_date", "ASC"], ["reservation_time", "ASC"], ["id", "ASC"]],
    limit
  });

  return rows.map((row) => {
    const plain = row.get({ plain: true });
    return {
      ...plain,
      canEdit: ["pending", "confirmed"].includes(plain.status),
      allowedTransitions: STATUS_TRANSITIONS[plain.status] || []
    };
  });
}

export async function getStatusCounts({ date = null } = {}) {
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const where = isValidDateString(date) ? { reservation_date: date } : {};
  const rows = await Reservation.findAll({
    attributes: ["status", [fn("COUNT", col("id")), "count"]],
    where,
    group: ["status"],
    raw: true
  });
  for (const row of rows) {
    if (Object.hasOwn(counts, row.status)) counts[row.status] = Number(row.count) || 0;
  }
  return counts;
}

/** Daily, per-table and overall aggregation used by the admin reports page. */
export async function getReservationReports({ from = null, to = null } = {}) {
  const where = {};
  if (isValidDateString(from) && isValidDateString(to)) {
    where.reservation_date = { [Op.between]: [from, to] };
  } else if (isValidDateString(from)) {
    where.reservation_date = { [Op.gte]: from };
  } else if (isValidDateString(to)) {
    where.reservation_date = { [Op.lte]: to };
  }

  const rows = await Reservation.findAll({
    where,
    attributes: ["id", "reservation_date", "reservation_time", "party_size", "status", "table_id"],
    order: [["reservation_date", "ASC"], ["reservation_time", "ASC"]],
    raw: true
  });
  const tables = await DiningTable.findAll({
    attributes: ["id", "table_number", "status"],
    order: [["table_number", "ASC"]],
    raw: true
  });

  const byStatus = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const daily = new Map();
  const perTable = new Map(
    tables.map((table) => [
      table.id,
      { table_id: table.id, table_number: table.table_number, table_status: table.status, total: 0, guests: 0, no_shows: 0 }
    ])
  );
  let totalGuests = 0;

  for (const row of rows) {
    const status = STATUSES.includes(row.status) ? row.status : "pending";
    const guests = Number(row.party_size) || 0;
    byStatus[status] += 1;
    totalGuests += guests;

    const date = String(row.reservation_date).slice(0, 10);
    if (!daily.has(date)) {
      daily.set(date, { date, total: 0, guests: 0, confirmed: 0, seated: 0, completed: 0, cancelled: 0, no_show: 0 });
    }
    const day = daily.get(date);
    day.total += 1;
    day.guests += guests;
    if (Object.hasOwn(day, status)) day[status] += 1;

    if (perTable.has(row.table_id)) {
      const table = perTable.get(row.table_id);
      table.total += 1;
      table.guests += guests;
      if (status === "no_show") table.no_shows += 1;
    }
  }

  const total = rows.length;
  const percent = (value) => (total ? Number(((value / total) * 100).toFixed(1)) : 0);
  return {
    from: isValidDateString(from) ? from : null,
    to: isValidDateString(to) ? to : null,
    summary: {
      total,
      total_guests: totalGuests,
      average_party_size: total ? Number((totalGuests / total).toFixed(1)) : 0,
      no_show_rate: percent(byStatus.no_show),
      completion_rate: percent(byStatus.completed),
      cancellation_rate: percent(byStatus.cancelled)
    },
    byStatus: Object.entries(byStatus).map(([status, count]) => ({ status, count })),
    byDate: [...daily.values()],
    byTable: [...perTable.values()]
  };
}
