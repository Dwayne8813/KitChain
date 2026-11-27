import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const Cart = sequelize.define(
  "Cart",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    user_id: { type: DataTypes.INTEGER, allowNull: false },
    status: { type: DataTypes.ENUM("active", "closed"), allowNull: false, defaultValue: "active" },
    active_user_id: { type: DataTypes.INTEGER, allowNull: true, unique: true }
  },
  { tableName: "carts" }
);

export const CartItem = sequelize.define(
  "CartItem",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    cart_id: { type: DataTypes.INTEGER, allowNull: false },
    product_id: { type: DataTypes.INTEGER, allowNull: false },
    quantity: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1, max: 99 } }
  },
  { tableName: "cart_items" }
);
