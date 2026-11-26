import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const Employee = sequelize.define(
  "Employee",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    employee_code: { type: DataTypes.STRING(50), allowNull: false, unique: true },
    first_name: { type: DataTypes.STRING(100), allowNull: false },
    last_name: { type: DataTypes.STRING(100), allowNull: false },
    position: { type: DataTypes.STRING(100), allowNull: false },
    contact_number: { type: DataTypes.STRING(30), allowNull: false },
    daily_rate: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    employment_status: { type: DataTypes.ENUM("active", "inactive"), allowNull: false, defaultValue: "active" },
    user_id: { type: DataTypes.INTEGER, allowNull: true, unique: true }
  },
  { tableName: "employees" }
);

export const Attendance = sequelize.define(
  "Attendance",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    employee_id: { type: DataTypes.INTEGER, allowNull: false },
    attendance_date: { type: DataTypes.DATEONLY, allowNull: false },
    time_in: { type: DataTypes.TIME, allowNull: true },
    time_out: { type: DataTypes.TIME, allowNull: true },
    status: {
      type: DataTypes.ENUM("present", "late", "half_day", "excuse_letter", "absent"),
      allowNull: false,
      defaultValue: "present"
    },
    remarks: { type: DataTypes.TEXT, allowNull: true },
    recorded_by: { type: DataTypes.INTEGER, allowNull: true }
  },
  {
    tableName: "attendance",
    indexes: [{ unique: true, fields: ["employee_id", "attendance_date"] }]
  }
);

export const AttendanceLog = sequelize.define(
  "AttendanceLog",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    employee_id: { type: DataTypes.INTEGER, allowNull: false },
    performed_by: { type: DataTypes.INTEGER, allowNull: false },
    action: { type: DataTypes.ENUM("time_in", "time_out", "correction"), allowNull: false },
    details: { type: DataTypes.TEXT, allowNull: true }
  },
  { tableName: "attendance_logs" }
);

export const Payroll = sequelize.define(
  "Payroll",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    employee_id: { type: DataTypes.INTEGER, allowNull: false },
    pay_period_start: { type: DataTypes.DATEONLY, allowNull: false },
    pay_period_end: { type: DataTypes.DATEONLY, allowNull: false },
    daily_rate: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    days_worked: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
    basic_pay: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    overtime_hours: { type: DataTypes.DECIMAL(6, 2), allowNull: false, defaultValue: 0 },
    overtime_pay: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    total_deductions: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    net_pay: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    payment_status: { type: DataTypes.ENUM("pending", "released"), allowNull: false, defaultValue: "pending" },
    payment_date: { type: DataTypes.DATEONLY, allowNull: true }
  },
  {
    tableName: "payroll",
    indexes: [{ unique: true, fields: ["employee_id", "pay_period_start", "pay_period_end"] }]
  }
);

export const Deduction = sequelize.define(
  "Deduction",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    employee_id: { type: DataTypes.INTEGER, allowNull: false },
    payroll_id: { type: DataTypes.INTEGER, allowNull: true },
    deduction_type: { type: DataTypes.STRING(100), allowNull: false },
    description: { type: DataTypes.STRING(255), allowNull: true },
    amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
    deduction_date: { type: DataTypes.DATEONLY, allowNull: false },
    status: { type: DataTypes.ENUM("pending", "processed"), allowNull: false, defaultValue: "pending" }
  },
  { tableName: "deductions" }
);

export const PasswordReset = sequelize.define(
  "PasswordReset",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    user_id: { type: DataTypes.INTEGER, allowNull: false },
    reset_method: { type: DataTypes.ENUM("email", "admin"), allowNull: false, defaultValue: "email" },
    otp_hash: { type: DataTypes.STRING(255), allowNull: true },
    expires_at: { type: DataTypes.DATE, allowNull: true },
    verified_at: { type: DataTypes.DATE, allowNull: true },
    status: {
      type: DataTypes.ENUM("pending", "verified", "completed", "rejected"),
      allowNull: false,
      defaultValue: "pending"
    },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    handled_by: { type: DataTypes.INTEGER, allowNull: true }
  },
  { tableName: "password_resets" }
);
