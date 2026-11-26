import { Op } from "sequelize";
import { sequelize, Employee, Attendance, Deduction, Payroll } from "../models/index.js";
import { writeAudit } from "../utils/audit.js";

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_CREDIT = Object.freeze({
  present: 1,
  late: 1,
  half_day: 0.5,
  excuse_letter: 0,
  absent: 0
});

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function normalizeDate(value, label = "Date") {
  const match = DATE_ONLY.exec(String(value ?? "").trim());
  if (!match) throw httpError(400, `${label} must be in YYYY-MM-DD format.`);

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw httpError(400, `${label} is not a valid calendar date.`);
  }

  return `${match[1]}-${match[2]}-${match[3]}`;
}

function dateKey(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const match = DATE_ONLY.exec(String(value ?? "").trim());
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  return String(value ?? "").trim().slice(0, 10);
}

function parseTime(value) {
  if (value === null || value === undefined || value === "") return null;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(String(value).trim());
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] || 0);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

function numeric(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function round2(value) {
  const scaled = numeric(value) * 100;
  return Math.round(scaled + (scaled >= 0 ? 1e-9 : -1e-9)) / 100;
}

/**
 * Pure payroll calculation for one employee and one pay period.
 * Never writes to the database; callers supply already-scoped rows.
 */
export function calculatePayrollRecord({
  employee = {},
  attendance = [],
  deductions = [],
  startDate,
  endDate
} = {}) {
  const start = normalizeDate(startDate, "Start date");
  const end = normalizeDate(endDate, "End date");
  if (start > end) throw httpError(400, "Pay period start must not be after pay period end.");

  const dailyRate = Math.max(0, numeric(employee?.daily_rate));
  const rows = Array.isArray(attendance) ? attendance : [];
  const deductionRows = Array.isArray(deductions) ? deductions : [];

  let daysWorked = 0;
  let overtimeSeconds = 0;

  for (const row of rows) {
    if (!row) continue;
    const rowDate = dateKey(row.attendance_date);
    if (rowDate && (rowDate < start || rowDate > end)) continue;

    daysWorked += DAY_CREDIT[row.status] ?? 0;

    if (!row.time_in || !row.time_out) continue;
    const timeIn = parseTime(row.time_in);
    const timeOut = parseTime(row.time_out);
    if (timeIn === null || timeOut === null) continue;

    const workedSeconds = timeOut < timeIn ? timeOut + 86400 - timeIn : timeOut - timeIn;
    overtimeSeconds += Math.max(0, workedSeconds - 8 * 3600);
  }

  const overtimeHours = overtimeSeconds / 3600;
  const hourlyRate = dailyRate / 8;
  const overtimePay = hourlyRate * 1.25 * overtimeHours;
  const basicPay = dailyRate * daysWorked;

  const totalDeductions = deductionRows.reduce((sum, row) => {
    if (!row || row.status !== "pending") return sum;
    const deductionDate = dateKey(row.deduction_date);
    if (deductionDate && (deductionDate < start || deductionDate > end)) return sum;
    return sum + Math.max(0, numeric(row.amount));
  }, 0);

  const netPay = Math.max(0, basicPay + overtimePay - totalDeductions);

  return {
    daily_rate: round2(dailyRate),
    days_worked: round2(daysWorked),
    basic_pay: round2(basicPay),
    overtime_hours: round2(overtimeHours),
    overtime_pay: round2(overtimePay),
    total_deductions: round2(totalDeductions),
    net_pay: round2(netPay)
  };
}

/**
 * Generate payroll for every employee that does not already have a record
 * for the exact period. All writes happen in one transaction.
 */
export async function generatePayroll({ startDate, endDate, performedBy = null, req = null } = {}) {
  const { start, end } = (() => {
    const validStart = normalizeDate(startDate, "Start date");
    const validEnd = normalizeDate(endDate, "End date");
    if (validStart > validEnd) throw httpError(400, "Pay period start must not be after pay period end.");
    return { start: validStart, end: validEnd };
  })();

  return sequelize.transaction(async (transaction) => {
    const existing = await Payroll.findAll({
      where: { pay_period_start: start, pay_period_end: end },
      attributes: ["employee_id"],
      transaction
    });
    const alreadyGenerated = new Set(existing.map((row) => row.employee_id));

    const employees = await Employee.findAll({ order: [["id", "ASC"]], transaction });
    const records = [];
    const skipped = [];

    for (const employee of employees) {
      if (alreadyGenerated.has(employee.id)) {
        skipped.push(employee.id);
        continue;
      }

      const attendance = await Attendance.findAll({
        where: {
          employee_id: employee.id,
          attendance_date: { [Op.between]: [start, end] }
        },
        transaction
      });
      const deductions = await Deduction.findAll({
        where: {
          employee_id: employee.id,
          status: "pending",
          deduction_date: { [Op.between]: [start, end] }
        },
        transaction
      });

      const values = calculatePayrollRecord({
        employee,
        attendance,
        deductions,
        startDate: start,
        endDate: end
      });

      try {
        const payroll = await Payroll.create(
          {
            employee_id: employee.id,
            pay_period_start: start,
            pay_period_end: end,
            payment_status: "pending",
            ...values
          },
          { transaction }
        );
        records.push(payroll);
      } catch (error) {
        // The unique index is the final guard against concurrent generation.
        if (error.name !== "SequelizeUniqueConstraintError") throw error;
        skipped.push(employee.id);
      }
    }

    await writeAudit({
      req,
      userId: performedBy,
      action: "PAYROLL_GENERATED",
      entityType: "Payroll",
      entityId: null,
      details: {
        pay_period_start: start,
        pay_period_end: end,
        generated: records.length,
        skipped: skipped.length
      }
    });

    return {
      generated: records.length,
      created: records.length,
      skipped: skipped.length,
      records,
      payrolls: records,
      pay_period_start: start,
      pay_period_end: end
    };
  });
}

/** Release a pending payroll and close out the deductions in its period. */
export async function releasePayroll({ payrollId, performedBy = null, req = null } = {}) {
  const id = Number(payrollId);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, "A valid payroll record is required.");

  return sequelize.transaction(async (transaction) => {
    const payroll = await Payroll.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!payroll) throw httpError(404, "Payroll record not found.");
    if (payroll.payment_status === "released") {
      throw httpError(400, "This payroll has already been released.");
    }

    const paymentDate = new Date().toISOString().slice(0, 10);
    payroll.payment_status = "released";
    payroll.payment_date = paymentDate;
    await payroll.save({ transaction });

    await Deduction.update(
      { status: "processed", payroll_id: payroll.id },
      {
        where: {
          employee_id: payroll.employee_id,
          status: "pending",
          deduction_date: {
            [Op.between]: [payroll.pay_period_start, payroll.pay_period_end]
          }
        },
        transaction
      }
    );

    await writeAudit({
      req,
      userId: performedBy,
      action: "PAYROLL_RELEASED",
      entityType: "Payroll",
      entityId: payroll.id,
      details: {
        employee_id: payroll.employee_id,
        pay_period_start: payroll.pay_period_start,
        pay_period_end: payroll.pay_period_end,
        payment_date: paymentDate,
        net_pay: round2(payroll.net_pay)
      }
    });

    return payroll;
  });
}
