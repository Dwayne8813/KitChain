import { User } from "./user.js";
import { Employee, Attendance, AttendanceLog, Payroll, Deduction, PasswordReset } from "./hr.js";
import { Category, Product, Supplier, StockMovement } from "./catalog.js";
import { Customer, DiningTable, Reservation } from "./customers.js";
import { Order, OrderItem, Payment, ServiceRequest, RequestStatusHistory, Notification } from "./sales.js";
import { AuditLog } from "./system.js";

// Identity / HR
Employee.belongsTo(User, { foreignKey: "user_id", as: "user" });
User.hasOne(Employee, { foreignKey: "user_id", as: "employeeProfile" });
User.belongsTo(Employee, { foreignKey: "employee_id", as: "employee" });

Employee.hasMany(Attendance, { foreignKey: "employee_id", as: "attendances" });
Attendance.belongsTo(Employee, { foreignKey: "employee_id", as: "employee" });

Employee.hasMany(AttendanceLog, { foreignKey: "employee_id", as: "attendanceLogs" });
AttendanceLog.belongsTo(Employee, { foreignKey: "employee_id", as: "employee" });

Employee.hasMany(Payroll, { foreignKey: "employee_id", as: "payrolls" });
Payroll.belongsTo(Employee, { foreignKey: "employee_id", as: "employee" });

Employee.hasMany(Deduction, { foreignKey: "employee_id", as: "deductions" });
Deduction.belongsTo(Employee, { foreignKey: "employee_id", as: "employee" });
Payroll.hasMany(Deduction, { foreignKey: "payroll_id", as: "deductions" });
Deduction.belongsTo(Payroll, { foreignKey: "payroll_id", as: "payroll" });

User.hasMany(Attendance, { foreignKey: "recorded_by", as: "recordedAttendances" });
Attendance.belongsTo(User, { foreignKey: "recorded_by", as: "recorder" });

User.hasMany(AttendanceLog, { foreignKey: "performed_by", as: "performedAttendanceLogs" });
AttendanceLog.belongsTo(User, { foreignKey: "performed_by", as: "performer" });

User.hasMany(PasswordReset, { foreignKey: "user_id", as: "passwordResetRequests" });
PasswordReset.belongsTo(User, { foreignKey: "user_id", as: "user" });
User.hasMany(PasswordReset, { foreignKey: "handled_by", as: "handledPasswordResets" });
PasswordReset.belongsTo(User, { foreignKey: "handled_by", as: "handler" });

// Catalog / inventory
Category.hasMany(Product, { foreignKey: "category_id", as: "products" });
Product.belongsTo(Category, { foreignKey: "category_id", as: "category" });

Product.hasMany(StockMovement, { foreignKey: "product_id", as: "stockMovements" });
StockMovement.belongsTo(Product, { foreignKey: "product_id", as: "product" });

// Customers / reservations
Customer.hasMany(Reservation, { foreignKey: "customer_id", as: "reservations" });
Reservation.belongsTo(Customer, { foreignKey: "customer_id", as: "customer" });
DiningTable.hasMany(Reservation, { foreignKey: "table_id", as: "reservations" });
Reservation.belongsTo(DiningTable, { foreignKey: "table_id", as: "table" });

// Orders
Customer.hasMany(Order, { foreignKey: "customer_id", as: "orders" });
Order.belongsTo(Customer, { foreignKey: "customer_id", as: "customer" });
User.hasMany(Order, { foreignKey: "cashier_id", as: "cashierOrders" });
Order.belongsTo(User, { foreignKey: "cashier_id", as: "cashier" });
DiningTable.hasMany(Order, { foreignKey: "table_id", as: "orders" });
Order.belongsTo(DiningTable, { foreignKey: "table_id", as: "table" });

Order.hasMany(OrderItem, { foreignKey: "order_id", as: "items" });
OrderItem.belongsTo(Order, { foreignKey: "order_id", as: "order" });
Product.hasMany(OrderItem, { foreignKey: "product_id", as: "orderItems" });
OrderItem.belongsTo(Product, { foreignKey: "product_id", as: "product" });

Order.hasOne(Payment, { foreignKey: "order_id", as: "payment" });
Payment.belongsTo(Order, { foreignKey: "order_id", as: "order" });
User.hasMany(Payment, { foreignKey: "verified_by", as: "verifiedPayments" });
Payment.belongsTo(User, { foreignKey: "verified_by", as: "verifier" });

// Service requests
Customer.hasMany(ServiceRequest, { foreignKey: "customer_id", as: "serviceRequests" });
ServiceRequest.belongsTo(Customer, { foreignKey: "customer_id", as: "customer" });
ServiceRequest.hasMany(RequestStatusHistory, { foreignKey: "service_request_id", as: "history" });
RequestStatusHistory.belongsTo(ServiceRequest, { foreignKey: "service_request_id", as: "serviceRequest" });
User.hasMany(RequestStatusHistory, { foreignKey: "changed_by", as: "requestStatusChanges" });
RequestStatusHistory.belongsTo(User, { foreignKey: "changed_by", as: "changedBy" });

// Notifications / audit
User.hasMany(Notification, { foreignKey: "user_id", as: "notifications" });
Notification.belongsTo(User, { foreignKey: "user_id", as: "user" });
User.hasMany(AuditLog, { foreignKey: "user_id", as: "auditLogs" });
AuditLog.belongsTo(User, { foreignKey: "user_id", as: "actor" });

export {
  User,
  Employee,
  Attendance,
  AttendanceLog,
  Payroll,
  Deduction,
  PasswordReset,
  Category,
  Product,
  Supplier,
  StockMovement,
  Customer,
  DiningTable,
  Reservation,
  Order,
  OrderItem,
  Payment,
  ServiceRequest,
  RequestStatusHistory,
  Notification,
  AuditLog
};
