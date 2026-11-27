import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const Customer = sequelize.define(
  "Customer",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    user_id: { type: DataTypes.INTEGER, allowNull: true, unique: true },
    name: { type: DataTypes.STRING(150), allowNull: false },
    phone: { type: DataTypes.STRING(30), allowNull: false, unique: true },
    email: { type: DataTypes.STRING(255), allowNull: true },
    address: { type: DataTypes.STRING(500), allowNull: true },
    status: { type: DataTypes.ENUM("active", "inactive"), allowNull: false, defaultValue: "active" },
    is_archived: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    archived_at: { type: DataTypes.DATE, allowNull: true }
  },
  { tableName: "customers" }
);

export const DiningTable = sequelize.define(
  "DiningTable",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    table_number: { type: DataTypes.STRING(30), allowNull: false, unique: true },
    capacity: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1 } },
    status: {
      type: DataTypes.ENUM("available", "occupied", "out_of_service"),
      allowNull: false,
      defaultValue: "available"
    }
  },
  { tableName: "dining_tables" }
);

export const Reservation = sequelize.define(
  "Reservation",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    customer_id: { type: DataTypes.INTEGER, allowNull: false },
    table_id: { type: DataTypes.INTEGER, allowNull: false },
    reservation_date: { type: DataTypes.DATEONLY, allowNull: false },
    reservation_time: { type: DataTypes.TIME, allowNull: false },
    party_size: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1 } },
    duration_minutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 90 },
    status: {
      type: DataTypes.ENUM("pending", "confirmed", "seated", "completed", "cancelled", "no_show"),
      allowNull: false,
      defaultValue: "pending"
    },
    notes: { type: DataTypes.TEXT, allowNull: true },
    legacy_reference_number: { type: DataTypes.STRING(50), allowNull: true }
  },
  {
    tableName: "reservations",
    indexes: [
      { fields: ["reservation_date", "reservation_time"] },
      { fields: ["table_id", "reservation_date", "status"] }
    ]
  }
);
