import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";
import { config } from "../config/env.js";

export const AuditLog = sequelize.define(
  "AuditLog",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
    action: { type: DataTypes.STRING(100), allowNull: false },
    entity_type: { type: DataTypes.STRING(80), allowNull: true },
    entity_id: { type: DataTypes.INTEGER, allowNull: true },
    details: { type: DataTypes.JSON, allowNull: true },
    ip_address: { type: DataTypes.STRING(64), allowNull: true }
  },
  { tableName: "audit_logs", updatedAt: false }
);

export const StorefrontSetting = sequelize.define(
  "StorefrontSetting",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, defaultValue: 1 },
    hero_headline: { type: DataTypes.STRING(180), allowNull: false, defaultValue: "Good food. Easy ordering." },
    hero_subtitle: {
      type: DataTypes.STRING(500),
      allowNull: false,
      defaultValue: "Browse our menu, reserve a table, and order from the comfort of your home."
    },
    hero_cta_label: { type: DataTypes.STRING(60), allowNull: false, defaultValue: "Explore Menu" },
    hero_image_url: {
      type: DataTypes.STRING(2048),
      allowNull: false,
      defaultValue: "https://images.unsplash.com/photo-1579027989536-b7b1f875659b?auto=format&fit=crop&w=2000&q=84"
    },
    featured_product_ids: { type: DataTypes.JSON, allowNull: true, defaultValue: [] },
    hidden_product_ids: { type: DataTypes.JSON, allowNull: true, defaultValue: [] },
    featured_category_ids: { type: DataTypes.JSON, allowNull: true, defaultValue: [] },
    gcash_account_name: { type: DataTypes.STRING(150), allowNull: false, defaultValue: config.gcash.accountName },
    gcash_number: { type: DataTypes.STRING(30), allowNull: true, defaultValue: config.gcash.number },
    gcash_qr_image: { type: DataTypes.STRING(255), allowNull: true, defaultValue: config.gcash.qrImage }
  },
  { tableName: "storefront_settings" }
);

export async function getStorefrontSettings() {
  let settings = await StorefrontSetting.findByPk(1);
  if (!settings) {
    try {
      settings = await StorefrontSetting.create({ id: 1 });
    } catch (error) {
      if (error.name !== "SequelizeUniqueConstraintError") throw error;
      settings = await StorefrontSetting.findByPk(1);
    }
  }
  const plain = settings.get({ plain: true });
  return {
    ...plain,
    featured_product_ids: Array.isArray(plain.featured_product_ids) ? plain.featured_product_ids : [],
    hidden_product_ids: Array.isArray(plain.hidden_product_ids) ? plain.hidden_product_ids : [],
    featured_category_ids: Array.isArray(plain.featured_category_ids) ? plain.featured_category_ids : []
  };
}
