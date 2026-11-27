import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const PurchaseOrder = sequelize.define(
  "PurchaseOrder",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    reference_number: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    supplier_id: { type: DataTypes.INTEGER, allowNull: false },
    status: { type: DataTypes.ENUM("pending", "received", "cancelled"), allowNull: false, defaultValue: "pending" },
    total_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
    received_by: { type: DataTypes.INTEGER, allowNull: true },
    received_at: { type: DataTypes.DATE, allowNull: true }
  },
  { tableName: "purchase_orders", indexes: [{ fields: ["status", "created_at"] }] }
);

export const PurchaseOrderItem = sequelize.define(
  "PurchaseOrderItem",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    purchase_order_id: { type: DataTypes.INTEGER, allowNull: false },
    product_id: { type: DataTypes.INTEGER, allowNull: false },
    quantity: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    unit_cost: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    line_total: { type: DataTypes.DECIMAL(12, 2), allowNull: false }
  },
  { tableName: "purchase_order_items", indexes: [{ fields: ["purchase_order_id"] }, { fields: ["product_id"] }] }
);
