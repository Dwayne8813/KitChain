import { Router } from "express";
import bcrypt from "bcryptjs";
import { Op } from "sequelize";
import {
  sequelize,
  Employee,
  Attendance,
  AttendanceLog,
  Payroll,
  Deduction,
  User
} from "../../models/index.js";
import { requireAuth, requireManager } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { generatePayroll, releasePayroll, normalizeDate } from "../../services/payroll.js";
import { writeAudit } from "../../utils/audit.js";

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "Payroll management";
  next();
});

const ATTENDANCE_STATUSES = ["present", "late", "half_day", "excuse_letter", "absent"];
const HR_LINKS = [
  { href: "/hr/employees", label: "Employees" },
  { href: "/hr/attendance", label: "Attendance" },
  { href: "/hr/my-attendance", label: "My attendance" },
  { href: "/hr/payroll", label: "Payroll" },
  { href: "/hr/my-payroll", label: "My payroll" },
  { href: "/hr/deductions", label: "Deductions" },
  { href: "/hr/deductions/history", label: "Deduction history" }
];

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function plain(rows) {
  return rows.map((row) => (typeof row?.get === "function" ? row.get({ plain: true }) : row));
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function monthStartISO() {
  return `${todayISO().slice(0, 7)}-01`;
}

function safeDate(value, fallback = "") {
  try {
    return normalizeDate(value);
  } catch {
    return fallback;
  }
}

function normalizeTimeInput(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  return /^\d{2}:\d{2}$/.test(text) ? `${text}:00` : text;
}

function validTimeInput(value) {
  const text = String(value ?? "").trim();
  return !text || /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(text);
}

async function findOwnEmployee(user) {
  const clauses = [{ user_id: user.id }];
  if (user.employee_id) clauses.push({ id: user.employee_id });
  return Employee.findOne({ where: { [Op.or]: clauses } });
}

function navLinks(activePath) {
  return HR_LINKS.map((link) => ({ ...link, active: link.href === activePath }));
}

// Employees ---------------------------------------------------------------

router.get("/employees", ...requireManager, asyncRoute(async (_req, res) => {
  const employees = plain(await Employee.findAll({
    include: [{ model: User, as: "user", attributes: ["id", "username", "email", "role", "status"] }],
    order: [["id", "DESC"]]
  }));

  return res.render("hr/employees", {
    title: "Employees | KitChain",
    employees,
    links: navLinks("/hr/employees")
  });
}));

router.get("/employees/add", ...requireManager, (req, res) => {
  return res.render("hr/employee-form", {
    title: "Add employee | KitChain",
    employee: {},
    errors: [],
    createAccount: false,
    formAction: "/hr/employees/add",
    links: navLinks("/hr/employees")
  });
});

router.post("/employees/add", ...requireManager, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const employeeCode = String(body.employee_code ?? "").trim();
  const firstName = String(body.first_name ?? "").trim();
  const lastName = String(body.last_name ?? "").trim();
  const position = String(body.position ?? "").trim();
  const contactNumber = String(body.contact_number ?? "").trim();
  const dailyRate = Number(body.daily_rate);
  const employmentStatus = ["active", "inactive"].includes(body.employment_status)
    ? body.employment_status
    : "active";

  const wantsAccount = ["on", "true", "1"].includes(String(body.create_account ?? "").trim());
  const username = String(body.username ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");

  const errors = [];
  if (!employeeCode) errors.push("Employee code is required.");
  if (!firstName) errors.push("First name is required.");
  if (!lastName) errors.push("Last name is required.");
  if (!position) errors.push("Position is required.");
  if (!contactNumber) errors.push("Contact number is required.");
  if (!Number.isFinite(dailyRate) || dailyRate < 0) {
    errors.push("Daily rate must be a valid non-negative amount.");
  }
  if (wantsAccount) {
    if (!username) errors.push("Username is required for the staff account.");
    if (!email) errors.push("Email is required for the staff account.");
    if (password.length < 8) errors.push("Staff account password must be at least 8 characters.");
  }

  if (errors.length) {
    req.flash("error_msg", errors[0]);
    return res.status(400).render("hr/employee-form", {
      title: "Add employee | KitChain",
      employee: body,
      errors,
      createAccount: wantsAccount,
      formAction: "/hr/employees/add",
      links: navLinks("/hr/employees")
    });
  }

  try {
    const employee = await sequelize.transaction(async (transaction) => {
      const duplicate = await Employee.findOne({
        where: { employee_code: employeeCode },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (duplicate) throw httpError(400, "That employee code is already in use.");

      if (wantsAccount) {
        const duplicateAccount = await User.findOne({
          where: { [Op.or]: [{ username }, { email }] },
          transaction
        });
        if (duplicateAccount) throw httpError(400, "That username or email is already in use.");
      }

      const created = await Employee.create(
        {
          employee_code: employeeCode,
          first_name: firstName,
          last_name: lastName,
          position,
          contact_number: contactNumber,
          daily_rate: dailyRate.toFixed(2),
          employment_status: employmentStatus
        },
        { transaction }
      );

      if (wantsAccount) {
        const passwordHash = await bcrypt.hash(password, 10);
        const account = await User.create(
          {
            full_name: `${firstName} ${lastName}`,
            username,
            email,
            phone: contactNumber,
            password_hash: passwordHash,
            role: "staff",
            status: "active",
            employee_id: created.id
          },
          { transaction }
        );
        created.user_id = account.id;
        await created.save({ transaction });
      }

      return created;
    });

    await writeAudit({
      req,
      userId: req.user?.id,
      action: "EMPLOYEE_CREATED",
      entityType: "Employee",
      entityId: employee.id,
      details: { employee_code: employeeCode, staff_account: wantsAccount }
    });
    req.flash("success_msg", `Employee ${employeeCode} was added.`);
    return res.redirect("/hr/employees");
  } catch (error) {
    if (error.status) {
      req.flash("error_msg", error.message);
    } else if (error.name === "SequelizeUniqueConstraintError") {
      req.flash("error_msg", "That employee code or account detail is already in use.");
    } else {
      console.error("[hr] Failed to add employee:", error);
      req.flash("error_msg", "Could not add the employee. Please try again.");
    }
    return res.redirect("/hr/employees/add");
  }
}));

// Attendance --------------------------------------------------------------

router.get("/attendance", ...requireManager, asyncRoute(async (req, res) => {
  const filterDate = safeDate(req.query.date);
  const filterEmployeeId = Number(req.query.employee_id);
  const where = {};
  if (filterDate) where.attendance_date = filterDate;
  if (Number.isInteger(filterEmployeeId) && filterEmployeeId > 0) {
    where.employee_id = filterEmployeeId;
  }

  const [records, employees] = await Promise.all([
    Attendance.findAll({
      where,
      include: [{
        model: Employee,
        as: "employee",
        attributes: ["id", "employee_code", "first_name", "last_name"]
      }],
      order: [["attendance_date", "DESC"], ["id", "DESC"]]
    }),
    Employee.findAll({
      attributes: ["id", "employee_code", "first_name", "last_name"],
      order: [["last_name", "ASC"]]
    })
  ]);

  return res.render("hr/attendance", {
    title: "Attendance | KitChain",
    records: plain(records),
    employees: plain(employees),
    filterDate,
    filterEmployeeId,
    links: navLinks("/hr/attendance")
  });
}));

router.get("/attendance/add", ...requireManager, asyncRoute(async (_req, res) => {
  const employees = plain(await Employee.findAll({
    attributes: ["id", "employee_code", "first_name", "last_name", "position"],
    order: [["last_name", "ASC"]]
  }));

  return res.render("hr/attendance-form", {
    title: "Record attendance | KitChain",
    employees,
    record: { attendance_date: todayISO(), status: "present" },
    errors: [],
    formAction: "/hr/attendance/add",
    links: navLinks("/hr/attendance")
  });
}));

router.post("/attendance/add", ...requireManager, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const employeeId = Number(body.employee_id);
  const status = String(body.status ?? "");
  const remarks = String(body.remarks ?? "").trim() || null;
  const timeIn = normalizeTimeInput(body.time_in);
  const timeOut = normalizeTimeInput(body.time_out);

  const errors = [];
  if (!Number.isInteger(employeeId) || employeeId <= 0) errors.push("Select an employee.");
  if (!ATTENDANCE_STATUSES.includes(status)) errors.push("Select a valid attendance status.");
  if (!validTimeInput(body.time_in) || !validTimeInput(body.time_out)) {
    errors.push("Times must use HH:MM or HH:MM:SS format.");
  }

  let attendanceDate = "";
  try {
    attendanceDate = normalizeDate(body.attendance_date, "Attendance date");
  } catch (error) {
    errors.push(error.message);
  }

  if (errors.length) {
    req.flash("error_msg", errors[0]);
    const employees = plain(await Employee.findAll({
      attributes: ["id", "employee_code", "first_name", "last_name"],
      order: [["last_name", "ASC"]]
    }));
    return res.status(400).render("hr/attendance-form", {
      title: "Record attendance | KitChain",
      employees,
      record: { ...body, employee_id: employeeId > 0 ? employeeId : null },
      errors,
      formAction: "/hr/attendance/add",
      links: navLinks("/hr/attendance")
    });
  }

  try {
    await sequelize.transaction(async (transaction) => {
      const employee = await Employee.findByPk(employeeId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!employee) throw httpError(400, "The selected employee does not exist.");

      const duplicate = await Attendance.findOne({
        where: { employee_id: employeeId, attendance_date: attendanceDate },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (duplicate) {
        throw httpError(400, "Attendance for this employee and date was already recorded.");
      }

      const record = await Attendance.create(
        {
          employee_id: employeeId,
          attendance_date: attendanceDate,
          time_in: timeIn,
          time_out: timeOut,
          status,
          remarks,
          recorded_by: req.user.id
        },
        { transaction }
      );

      const action = timeIn && !timeOut ? "time_in" : !timeIn && timeOut ? "time_out" : "correction";
      await AttendanceLog.create(
        {
          employee_id: employeeId,
          performed_by: req.user.id,
          action,
          details: JSON.stringify({
            attendance_id: record.id,
            attendance_date: attendanceDate,
            status,
            time_in: timeIn,
            time_out: timeOut,
            remarks
          })
        },
        { transaction }
      );

      await writeAudit({
        req,
        userId: req.user.id,
        action: "ATTENDANCE_RECORDED",
        entityType: "Attendance",
        entityId: record.id,
        details: { employee_id: employeeId, attendance_date: attendanceDate, status }
      });
    });

    req.flash("success_msg", "Attendance recorded.");
    return res.redirect("/hr/attendance");
  } catch (error) {
    if (error.status) {
      req.flash("error_msg", error.message);
    } else if (error.name === "SequelizeUniqueConstraintError") {
      req.flash("error_msg", "Attendance for this employee and date was already recorded.");
    } else {
      console.error("[hr] Failed to record attendance:", error);
      req.flash("error_msg", "Could not record attendance. Please try again.");
    }
    return res.redirect("/hr/attendance/add");
  }
}));

router.get("/my-attendance", requireAuth, asyncRoute(async (req, res) => {
  const filterDate = safeDate(req.query.date);
  const employee = await findOwnEmployee(req.user);
  let records = [];

  if (employee) {
    const where = { employee_id: employee.id };
    if (filterDate) where.attendance_date = filterDate;
    records = plain(await Attendance.findAll({
      where,
      order: [["attendance_date", "DESC"], ["id", "DESC"]]
    }));
  } else {
    req.flash("error_msg", "No employee record is linked to your account.");
  }

  return res.render("hr/my-attendance", {
    title: "My attendance | KitChain",
    employee: employee ? employee.get({ plain: true }) : null,
    records,
    filterDate,
    links: navLinks("/hr/my-attendance")
  });
}));

// Payroll -----------------------------------------------------------------

router.get("/payroll", ...requireManager, asyncRoute(async (_req, res) => {
  const payrolls = plain(await Payroll.findAll({
    include: [{
      model: Employee,
      as: "employee",
      attributes: ["id", "employee_code", "first_name", "last_name"]
    }],
    order: [["pay_period_start", "DESC"], ["id", "DESC"]]
  }));

  return res.render("hr/payroll", {
    title: "Payroll | KitChain",
    payrolls,
    defaultStart: monthStartISO(),
    defaultEnd: todayISO(),
    links: navLinks("/hr/payroll")
  });
}));

router.post("/payroll/generate", ...requireManager, asyncRoute(async (req, res) => {
  try {
    const result = await generatePayroll({
      startDate: req.body?.start_date,
      endDate: req.body?.end_date,
      performedBy: req.user.id,
      req
    });
    req.flash(
      "success_msg",
      `Generated ${result.generated} payroll record(s) for ${result.pay_period_start} to ${result.pay_period_end}; skipped ${result.skipped} already generated.`
    );
  } catch (error) {
    if (error.status) {
      req.flash("error_msg", error.message);
    } else {
      console.error("[hr] Failed to generate payroll:", error);
      req.flash("error_msg", "Could not generate payroll. Please try again.");
    }
  }
  return res.redirect("/hr/payroll");
}));

router.post("/payroll/release", ...requireManager, asyncRoute(async (req, res) => {
  try {
    const payroll = await releasePayroll({
      payrollId: req.body?.payroll_id,
      performedBy: req.user.id,
      req
    });
    req.flash("success_msg", `Payroll #${payroll.id} was released.`);
  } catch (error) {
    if (error.status) {
      req.flash("error_msg", error.message);
    } else {
      console.error("[hr] Failed to release payroll:", error);
      req.flash("error_msg", "Could not release payroll. Please try again.");
    }
  }
  return res.redirect("/hr/payroll");
}));

router.get("/my-payroll", requireAuth, asyncRoute(async (req, res) => {
  const employee = await findOwnEmployee(req.user);
  let records = [];

  if (employee) {
    records = plain(await Payroll.findAll({
      where: { employee_id: employee.id },
      order: [["pay_period_start", "DESC"], ["id", "DESC"]]
    }));
  } else {
    req.flash("error_msg", "No employee record is linked to your account.");
  }

  return res.render("hr/my-payroll", {
    title: "My payroll | KitChain",
    employee: employee ? employee.get({ plain: true }) : null,
    records,
    links: navLinks("/hr/my-payroll")
  });
}));

// Deductions --------------------------------------------------------------

router.get("/deductions/history", ...requireManager, asyncRoute(async (_req, res) => {
  const deductions = plain(await Deduction.findAll({
    include: [{
      model: Employee,
      as: "employee",
      attributes: ["id", "employee_code", "first_name", "last_name"]
    }],
    where: { status: "processed" },
    order: [["deduction_date", "DESC"], ["id", "DESC"]]
  }));

  return res.render("hr/deductions", {
    title: "Deduction history | KitChain",
    deductions,
    employees: [],
    history: true,
    links: navLinks("/hr/deductions/history")
  });
}));

router.get("/deductions", ...requireManager, asyncRoute(async (_req, res) => {
  const [deductions, employees] = await Promise.all([
    Deduction.findAll({
      include: [{
        model: Employee,
        as: "employee",
        attributes: ["id", "employee_code", "first_name", "last_name"]
      }],
      where: { status: "pending" },
      order: [["deduction_date", "DESC"], ["id", "DESC"]]
    }),
    Employee.findAll({
      attributes: ["id", "employee_code", "first_name", "last_name"],
      order: [["last_name", "ASC"]]
    })
  ]);

  return res.render("hr/deductions", {
    title: "Deductions | KitChain",
    deductions: plain(deductions),
    employees: plain(employees),
    history: false,
    links: navLinks("/hr/deductions")
  });
}));

router.post("/deductions", ...requireManager, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const employeeId = Number(body.employee_id);
  const deductionType = String(body.deduction_type ?? "").trim();
  const description = String(body.description ?? "").trim() || null;
  const amount = Number(body.amount);

  const errors = [];
  if (!Number.isInteger(employeeId) || employeeId <= 0) errors.push("Select an employee.");
  if (!deductionType) errors.push("Deduction type is required.");
  if (!Number.isFinite(amount) || amount <= 0) errors.push("Amount must be greater than zero.");

  let deductionDate = "";
  try {
    deductionDate = normalizeDate(body.deduction_date, "Deduction date");
  } catch (error) {
    errors.push(error.message);
  }

  if (errors.length) {
    req.flash("error_msg", errors[0]);
    return res.redirect("/hr/deductions");
  }

  try {
    const employee = await Employee.findByPk(employeeId);
    if (!employee) throw httpError(400, "The selected employee does not exist.");

    const deduction = await Deduction.create({
      employee_id: employeeId,
      deduction_type: deductionType,
      description,
      amount: amount.toFixed(2),
      deduction_date: deductionDate,
      status: "pending"
    });

    await writeAudit({
      req,
      userId: req.user.id,
      action: "DEDUCTION_CREATED",
      entityType: "Deduction",
      entityId: deduction.id,
      details: {
        employee_id: employeeId,
        deduction_type: deductionType,
        amount: amount.toFixed(2),
        deduction_date: deductionDate
      }
    });
    req.flash("success_msg", "Pending deduction recorded.");
  } catch (error) {
    if (error.status) {
      req.flash("error_msg", error.message);
    } else {
      console.error("[hr] Failed to record deduction:", error);
      req.flash("error_msg", "Could not record the deduction. Please try again.");
    }
  }

  return res.redirect("/hr/deductions");
}));

export default router;
