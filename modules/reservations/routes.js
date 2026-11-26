import fs from "node:fs";
import { Router } from "express";
import hbs from "hbs";
import { requireStaff, requireAdmin } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import {
  createReservation,
  lookupReservation,
  cancelReservationByPhone,
  changeReservationStatus,
  editReservation,
  getReservationReports,
  getStatusCounts,
  listReservations,
  loadReservationDetails,
  normalizePhone,
  formatTime,
  parseTime,
  isValidDateString,
  OPENING_MINUTES,
  LAST_SLOT_MINUTES,
  STATUSES
} from "../../services/reservation.js";

// Shared views are registered by index.js; this module keeps its own badge
// partial next to the templates that use it.
hbs.registerPartial(
  "reservationStatusBadge",
  fs.readFileSync(new URL("../../views/reservations/status-badge.xian", import.meta.url), "utf8")
);

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "Reservation management";
  next();
});

const TIME_SLOTS = [];
for (let minutes = OPENING_MINUTES; minutes <= LAST_SLOT_MINUTES; minutes += 30) {
  TIME_SLOTS.push({ value: formatTime(minutes), label: formatTime(minutes) });
}
const PARTY_SIZES = Array.from({ length: 20 }, (_, index) => index + 1);

function localToday() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function pageOptions(title, extra = {}) {
  return {
    title,
    minDate: localToday(),
    slots: TIME_SLOTS,
    partySizes: PARTY_SIZES,
    statuses: STATUSES,
    ...extra
  };
}

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    const error = new Error("Invalid reservation ID.");
    error.status = 400;
    throw error;
  }
  return id;
}

function text(value, max = 150) {
  return String(value ?? "").trim().slice(0, max);
}

// Literal routes first: /new, /check, /cancel, /reports and /success must not
// be captured by /:id/... handlers below.
router.get("/new", (req, res) => {
  res.render(
    "reservations/new",
    pageOptions("Book a table | KitChain", {
      form: { name: "", phone: "", email: "", date: "", time: "", party_size: 2, notes: "" }
    })
  );
});

router.post("/", asyncRoute(async (req, res) => {
  const form = {
    name: text(req.body.name),
    phone: text(req.body.phone, 30),
    email: text(req.body.email, 255),
    date: text(req.body.date, 10),
    time: text(req.body.time, 8),
    party_size: Number(text(req.body.party_size, 4)) || 2,
    notes: text(req.body.notes, 1000)
  };

  try {
    const reservation = await createReservation({
      name: form.name,
      phone: form.phone,
      email: form.email || null,
      date: form.date,
      time: form.time,
      partySize: form.party_size,
      notes: form.notes,
      req
    });
    req.flash("success_msg", "Your table is reserved. Keep the reference number below.");
    return res.redirect(`/reservations/success/${reservation.id}`);
  } catch (error) {
    // res.locals.flash values were populated before this handler, so show the
    // validation error directly instead of flashing it for a later request.
    res.locals.error_msg = [error.message];
    return res.render("reservations/new", pageOptions("Book a table | KitChain", { form }));
  }
}));

router.get("/check", asyncRoute(async (req, res) => {
  const lookup = {
    reservation_id: text(req.query.reservation_id, 20),
    phone: text(req.query.phone, 30)
  };
  let reservation = null;
  let lookupError = null;

  if (lookup.reservation_id || lookup.phone) {
    if (!/^\d+$/.test(lookup.reservation_id) || normalizePhone(lookup.phone).length < 7) {
      lookupError = "Enter your reservation number and the phone number used to book.";
    } else {
      reservation = await lookupReservation({ id: lookup.reservation_id, phone: lookup.phone });
      if (!reservation) {
        lookupError = "No matching reservation was found. Check the reference number and phone number.";
      }
    }
  }

  return res.render(
    "reservations/check",
    pageOptions("Check your reservation | KitChain", {
      lookup,
      reservation,
      lookupError,
      canCancel: Boolean(reservation && ["pending", "confirmed"].includes(reservation.status))
    })
  );
}));

router.post("/cancel", asyncRoute(async (req, res) => {
  const lookup = {
    reservation_id: text(req.body.reservation_id, 20),
    phone: text(req.body.phone, 30)
  };
  try {
    if (!/^\d+$/.test(lookup.reservation_id)) throw new Error("Invalid reservation number.");
    const reservation = await cancelReservationByPhone({
      id: lookup.reservation_id,
      phone: lookup.phone,
      req
    });
    req.flash("success_msg", `Reservation #${reservation.id} has been cancelled.`);
  } catch (error) {
    req.flash("error_msg", error.message);
  }
  return res.redirect("/reservations/check");
}));

router.get("/reports", ...requireAdmin, asyncRoute(async (req, res) => {
  const from = isValidDateString(req.query.from) ? text(req.query.from, 10) : "";
  const to = isValidDateString(req.query.to) ? text(req.query.to, 10) : "";
  const reports = await getReservationReports({ from: from || null, to: to || null });
  return res.render(
    "reservations/reports",
    pageOptions("Reservation reports | KitChain", { filters: { from, to }, reports })
  );
}));

router.get("/success/:id", asyncRoute(async (req, res) => {
  const reservation = await loadReservationDetails(req.params.id);
  if (!reservation) {
    req.flash("error_msg", "That reservation could not be found.");
    return res.redirect("/reservations/new");
  }
  return res.render("reservations/success", pageOptions("Reservation confirmed | KitChain", { reservation }));
}));

router.get("/", ...requireStaff, asyncRoute(async (req, res) => {
  const filters = {
    date: isValidDateString(req.query.date) ? text(req.query.date, 10) : "",
    query: text(req.query.q, 100),
    status: STATUSES.includes(req.query.status) ? req.query.status : ""
  };
  const [reservations, statusCounts] = await Promise.all([
    listReservations({ date: filters.date || null, query: filters.query || null, status: filters.status || null }),
    getStatusCounts({ date: filters.date || null })
  ]);
  const statusCards = STATUSES.map((status) => ({ status, count: statusCounts[status] || 0 }));
  return res.render(
    "reservations/index",
    pageOptions("Reservations | KitChain", { reservations, statusCounts, statusCards, filters })
  );
}));

router.get("/:id/edit", ...requireStaff, asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  const reservation = await loadReservationDetails(id);
  if (!reservation) {
    req.flash("error_msg", "That reservation could not be found.");
    return res.redirect("/reservations");
  }
  if (!["pending", "confirmed"].includes(reservation.status)) {
    req.flash("error_msg", "Only pending or confirmed reservations can be edited.");
    return res.redirect("/reservations");
  }
  const storedTime = parseTime(reservation.reservation_time);
  const form = {
    date: String(reservation.reservation_date).slice(0, 10),
    time: storedTime === null ? "" : formatTime(storedTime),
    party_size: Number(reservation.party_size),
    notes: reservation.notes || ""
  };
  return res.render("reservations/edit", pageOptions("Edit reservation | KitChain", { reservation, form }));
}));

router.post("/:id/edit", ...requireStaff, asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  try {
    await editReservation({
      id,
      date: text(req.body.date, 10),
      time: text(req.body.time, 8),
      partySize: text(req.body.party_size, 4),
      notes: text(req.body.notes, 1000),
      req,
      performedBy: req.user?.id ?? null
    });
    req.flash("success_msg", `Reservation #${id} was updated.`);
    return res.redirect("/reservations");
  } catch (error) {
    req.flash("error_msg", error.message);
    return res.redirect(`/reservations/${id}/edit`);
  }
}));

router.post("/:id/status", ...requireStaff, asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  try {
    const reservation = await changeReservationStatus({
      id,
      status: text(req.body.status, 20),
      req,
      performedBy: req.user?.id ?? null
    });
    req.flash("success_msg", `Reservation #${id} is now ${reservation.status}.`);
  } catch (error) {
    req.flash("error_msg", error.message);
  }
  return res.redirect("/reservations");
}));

export default router;
