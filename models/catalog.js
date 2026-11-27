import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const Category = sequelize.define(
  "Category",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    name: { type: DataTypes.STRING(100), allowNull: false, unique: true },
    description: { type: DataTypes.TEXT, allowNull: true },
    status: { type: DataTypes.ENUM("active", "inactive"), allowNull: false, defaultValue: "active" },
    is_archived: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    archived_at: { type: DataTypes.DATE, allowNull: true }
  },
  { tableName: "categories" }
);

export const Product = sequelize.define(
  "Product",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    sku: { type: DataTypes.STRING(100), allowNull: false, unique: true },
    category_id: { type: DataTypes.INTEGER, allowNull: true },
    name: { type: DataTypes.STRING(150), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    price: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    cost: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    stock: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    reorder_level: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 5 },
    unit: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "pcs" },
    pack_size: { type: DataTypes.STRING(50), allowNull: true },
    amount_per_unit: { type: DataTypes.DECIMAL(12, 3), allowNull: true },
    amount_unit: { type: DataTypes.STRING(10), allowNull: true },
    expiry_date: { type: DataTypes.DATEONLY, allowNull: true },
    image_url: { type: DataTypes.STRING(500), allowNull: true },
    availability: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    status: { type: DataTypes.ENUM("active", "archived"), allowNull: false, defaultValue: "active" },
    is_archived: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    archived_at: { type: DataTypes.DATE, allowNull: true },
    archived_by: { type: DataTypes.INTEGER, allowNull: true }
  },
  { tableName: "products", indexes: [{ fields: ["category_id"] }, { fields: ["status"] }] }
);

export const Supplier = sequelize.define(
  "Supplier",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    name: { type: DataTypes.STRING(150), allowNull: false },
    contact_person: { type: DataTypes.STRING(150), allowNull: true },
    email: { type: DataTypes.STRING(255), allowNull: true },
    phone: { type: DataTypes.STRING(30), allowNull: true },
    address: { type: DataTypes.STRING(500), allowNull: true },
    status: { type: DataTypes.ENUM("active", "inactive"), allowNull: false, defaultValue: "active" },
    is_archived: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    archived_at: { type: DataTypes.DATE, allowNull: true }
  },
  { tableName: "suppliers" }
);

export const StockMovement = sequelize.define(
  "StockMovement",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    product_id: { type: DataTypes.INTEGER, allowNull: false },
    movement_type: {
      type: DataTypes.ENUM("purchase", "sale", "adjustment", "waste", "void", "return"),
      allowNull: false
    },
    quantity: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    unit_cost: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    reference_type: { type: DataTypes.STRING(50), allowNull: true },
    reference_id: { type: DataTypes.INTEGER, allowNull: true },
    performed_by: { type: DataTypes.INTEGER, allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true }
  },
  {
    tableName: "stock_movements",
    indexes: [{ fields: ["product_id"] }, { fields: ["created_at"] }]
  }
);
