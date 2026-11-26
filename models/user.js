import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const ROLES = Object.freeze(["admin", "manager", "cashier", "staff", "customer"]);

export const User = sequelize.define(
  "User",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    full_name: { type: DataTypes.STRING(150), allowNull: false },
    username: { type: DataTypes.STRING(50), allowNull: true, unique: true },
    email: { type: DataTypes.STRING(255), allowNull: false, unique: true, validate: { isEmail: true } },
    phone: { type: DataTypes.STRING(30), allowNull: true },
    password_hash: { type: DataTypes.STRING(255), allowNull: false },
    role: { type: DataTypes.ENUM(...ROLES), allowNull: false, defaultValue: "customer" },
    status: { type: DataTypes.ENUM("active", "inactive"), allowNull: false, defaultValue: "active" },
    employee_id: { type: DataTypes.INTEGER, allowNull: true, unique: true },
    recovery_email: { type: DataTypes.STRING(255), allowNull: true },
    email_verified_at: { type: DataTypes.DATE, allowNull: true },
    email_verification_token_hash: { type: DataTypes.STRING(64), allowNull: true, unique: true },
    email_verification_expires_at: { type: DataTypes.DATE, allowNull: true },
    email_verification_sent_at: { type: DataTypes.DATE, allowNull: true },
    google_id: { type: DataTypes.STRING(255), allowNull: true, unique: true }
  },
  { tableName: "users" }
);
