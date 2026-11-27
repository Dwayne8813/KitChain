import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const Order = sequelize.define(
  "Order",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    order_number: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    customer_id: { type: DataTypes.INTEGER, allowNull: true },
    cashier_id: { type: DataTypes.INTEGER, allowNull: true },
    channel: {
      type: DataTypes.ENUM("pos", "online", "catering", "delivery"),
      allowNull: false,
      defaultValue: "pos"
    },
    order_type: {
      type: DataTypes.ENUM("dine_in", "pickup", "delivery"),
      allowNull: false,
      defaultValue: "dine_in"
    },
    table_id: { type: DataTypes.INTEGER, allowNull: true },
    delivery_address: { type: DataTypes.STRING(500), allowNull: true },
    contact_number: { type: DataTypes.STRING(30), allowNull: true },
    subtotal: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    tax: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    tax_rate: { type: DataTypes.DECIMAL(5, 4), allowNull: false, defaultValue: 0.12 },
    discount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    delivery_fee: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    service_charge: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    total_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    status: {
      type: DataTypes.ENUM(
        "pending",
        "approved",
        "preparing",
        "ready",
        "out_for_delivery",
        "completed",
        "void",
        "refunded",
        "rejected",
        "cancelled"
      ),
      allowNull: false,
      defaultValue: "pending"
    },
    terms_accepted_at: { type: DataTypes.DATE, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    reviewed_by: { type: DataTypes.INTEGER, allowNull: true },
    reviewed_at: { type: DataTypes.DATE, allowNull: true },
    status_before_void: { type: DataTypes.STRING(30), allowNull: true },
    payment_status_before_void: { type: DataTypes.STRING(30), allowNull: true },
    voided_by: { type: DataTypes.INTEGER, allowNull: true },
    voided_at: { type: DataTypes.DATE, allowNull: true },
    restored_by: { type: DataTypes.INTEGER, allowNull: true },
    restored_at: { type: DataTypes.DATE, allowNull: true }
  },
  { tableName: "orders" }
);

export const OrderItem = sequelize.define(
  "OrderItem",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    order_id: { type: DataTypes.INTEGER, allowNull: false },
    product_id: { type: DataTypes.INTEGER, allowNull: true },
    product_name: { type: DataTypes.STRING(150), allowNull: false },
    unit_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    quantity: { type: DataTypes.DECIMAL(12, 3), allowNull: false, validate: { min: 0.001 } },
    subtotal: { type: DataTypes.DECIMAL(12, 2), allowNull: false }
  },
  { tableName: "order_items" }
);

export const Payment = sequelize.define(
  "Payment",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    order_id: { type: DataTypes.INTEGER, allowNull: false, unique: true },
    method: {
      type: DataTypes.ENUM("cash", "card", "digital", "gcash", "cash_on_delivery"),
      allowNull: false,
      defaultValue: "cash"
    },
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    reference_code: { type: DataTypes.STRING(100), allowNull: true, unique: true },
    receipt_image: { type: DataTypes.STRING(255), allowNull: true },
    cash_tendered: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    change_due: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    status: { type: DataTypes.ENUM("pending", "verified", "rejected"), allowNull: false, defaultValue: "pending" },
    verified_by: { type: DataTypes.INTEGER, allowNull: true },
    verified_at: { type: DataTypes.DATE, allowNull: true },
    remarks: { type: DataTypes.TEXT, allowNull: true }
  },
  { tableName: "payments" }
);

export const PaymentVerificationHistory = sequelize.define(
  "PaymentVerificationHistory",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    payment_id: { type: DataTypes.INTEGER, allowNull: false },
    action: { type: DataTypes.ENUM("verified", "rejected", "collected"), allowNull: false },
    reason: { type: DataTypes.TEXT, allowNull: true },
    changed_by: { type: DataTypes.INTEGER, allowNull: true },
    ip_address: { type: DataTypes.STRING(64), allowNull: true }
  },
  { tableName: "payment_verification_history", updatedAt: false }
);

export const ServiceRequest = sequelize.define(
  "ServiceRequest",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    customer_id: { type: DataTypes.INTEGER, allowNull: false },
    request_type: { type: DataTypes.ENUM("catering", "delivery"), allowNull: false },
    customer_name: { type: DataTypes.STRING(150), allowNull: false },
    contact_number: { type: DataTypes.STRING(30), allowNull: false },
    email: { type: DataTypes.STRING(255), allowNull: true },
    event_date: { type: DataTypes.DATEONLY, allowNull: true },
    event_time: { type: DataTypes.TIME, allowNull: true },
    event_location: { type: DataTypes.STRING(500), allowNull: true },
    guest_count: { type: DataTypes.INTEGER, allowNull: true },
    delivery_address: { type: DataTypes.STRING(500), allowNull: true },
    requested_date: { type: DataTypes.DATEONLY, allowNull: true },
    preferred_time: { type: DataTypes.TIME, allowNull: true },
    details: { type: DataTypes.TEXT, allowNull: false },
    special_instructions: { type: DataTypes.TEXT, allowNull: true },
    status: {
      type: DataTypes.ENUM("pending", "approved", "rejected", "completed", "cancelled"),
      allowNull: false,
      defaultValue: "pending"
    },
    rejection_reason: { type: DataTypes.TEXT, allowNull: true },
    reviewed_by: { type: DataTypes.INTEGER, allowNull: true },
    reviewed_at: { type: DataTypes.DATE, allowNull: true }
  },
  { tableName: "service_requests" }
);

export const RequestStatusHistory = sequelize.define(
  "RequestStatusHistory",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    service_request_id: { type: DataTypes.INTEGER, allowNull: false },
    previous_status: { type: DataTypes.STRING(30), allowNull: true },
    status: { type: DataTypes.STRING(30), allowNull: false },
    changed_by: { type: DataTypes.INTEGER, allowNull: false },
    reason: { type: DataTypes.TEXT, allowNull: true }
  },
  { tableName: "request_status_history" }
);

export const Notification = sequelize.define(
  "Notification",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    user_id: { type: DataTypes.INTEGER, allowNull: false },
    title: { type: DataTypes.STRING(150), allowNull: false },
    message: { type: DataTypes.TEXT, allowNull: false },
    link: { type: DataTypes.STRING(255), allowNull: true },
    is_read: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }
  },
  { tableName: "notifications" }
);
