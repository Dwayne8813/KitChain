  import { Router } from "express";
  import { Op } from "sequelize";
import {
    sequelize,
  Customer,
  Order,
  OrderItem,
  Payment,
  Product,
  Category,
  StockMovement,
  Supplier,
  User
} from "../../models/index.js";
import { requireAdmin, requireManager, requirePosUser } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { createOrder, findOrCreateCustomer } from "../../services/checkout.js";
import { buildSalesReport, parsePosItems, receiveStock, restoreOrder, voidOrder } from "../../services/pos.js";
import { config } from "../../config/env.js";
import { localDate, localMidnightUtc, addLocalDays } from "../../utils/timezone.js";

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "POS management";
  next();
});

const PRODUCT_LIMIT = 500;
const REPORT_PAGE_SIZE = 25;
const PAYMENT_METHODS = new Set(["cash", "card", "digital", "gcash", "cash_on_delivery"]);
const VOIDABLE_STATUSES = new Set(["completed", "approved", "ready"]);

function clean(value, max = 150) {
  return String(value ?? "").trim().slice(0, max);
}

function defaultRange() {
  const end = localDate(new Date());
  return { startDate: addLocalDays(end, -29), endDate: end };
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function reportFilters(req) {
  const fallback = defaultRange();
  let startDate = clean(req.query.startDate, 10);
  let endDate = clean(req.query.endDate, 10);
  if (!validDate(startDate)) startDate = fallback.startDate;
  if (!validDate(endDate)) endDate = fallback.endDate;
  if (startDate > endDate) {
    startDate = fallback.startDate;
    endDate = fallback.endDate;
    req.flash("error_msg", "Invalid date range. Showing the most recent 30 days.");
  }
  const method = PAYMENT_METHODS.has(String(req.query.method || "")) ? String(req.query.method) : "";
  const rawCashierId = clean(req.query.cashier, 20);
  const parsedCashierId = Number(rawCashierId);
  const cashierId = rawCashierId && Number.isSafeInteger(parsedCashierId) && parsedCashierId > 0
    ? parsedCashierId
    : null;
  if (rawCashierId && cashierId === null) req.flash("error_msg", "Invalid cashier filter was ignored.");
  const status = ["active", "void", "all"].includes(String(req.query.status)) ? String(req.query.status) : "active";
  return { startDate, endDate, method, cashierId, status };
}

function orderReportWhere(filters) {
  const where = {
    created_at: {
      [Op.gte]: localMidnightUtc(filters.startDate),
      [Op.lt]: localMidnightUtc(addLocalDays(filters.endDate, 1))
    }
  };
  if (filters.cashierId) where.cashier_id = filters.cashierId;
  if (filters.status === "void") where.status = "void";
  else if (filters.status === "active") where.status = { [Op.notIn]: ["void", "rejected", "cancelled"] };
  return where;
}

function reportParams(filters, page) {
  const params = new URLSearchParams({
    startDate: filters.startDate,
    endDate: filters.endDate,
    status: filters.status
  });
  if (filters.method) params.set("method", filters.method);
  if (filters.cashierId) params.set("cashier", String(filters.cashierId));
  if (page) params.set("page", String(page));
  return params;
}

async function reportSummary(filters) {
  const replacements = {
    startDate: localMidnightUtc(filters.startDate),
    endDate: localMidnightUtc(addLocalDays(filters.endDate, 1))
  };
  const conditions = ["o.created_at >= :startDate", "o.created_at < :endDate"];
  if (filters.method) {
    conditions.push("p.method = :method");
    replacements.method = filters.method;
  }
  if (filters.cashierId) {
    conditions.push("o.cashier_id = :cashierId");
    replacements.cashierId = filters.cashierId;
  }
  if (filters.status === "void") conditions.push("o.status = 'void'");
  else if (filters.status === "active") conditions.push("o.status NOT IN ('void','rejected','cancelled')");
  const [rows] = await sequelize.query(
    `SELECT
       COALESCE(SUM(CASE WHEN o.status NOT IN ('void','rejected','cancelled') THEN o.total_amount ELSE 0 END), 0) AS totalSales,
       SUM(CASE WHEN o.status NOT IN ('void','rejected','cancelled') THEN 1 ELSE 0 END) AS orderCount,
       SUM(CASE WHEN o.status = 'void' THEN 1 ELSE 0 END) AS voidCount,
       AVG(CASE WHEN o.status NOT IN ('void','rejected','cancelled') THEN o.total_amount ELSE NULL END) AS averageSale
     FROM orders o
     LEFT JOIN payments p ON p.order_id = o.id
     WHERE ${conditions.join(" AND ")}`,
    { replacements }
  );
  const totalSales = String(rows[0]?.totalSales || "0.00");
  const orderCount = Number(rows[0]?.orderCount || 0);
  return {
    totalSales,
    orderCount,
    voidCount: Number(rows[0]?.voidCount || 0),
    averageSale: String(rows[0]?.averageSale || "0.00")
  };
}

function friendlyError(error) {
  if (error?.name === "SequelizeValidationError" || error?.name === "SequelizeUniqueConstraintError") {
    const messages = (error.errors || []).map((item) => item.message).filter(Boolean);
    if (messages.length) return messages.join("; ");
  }
  if (error?.name === "SequelizeForeignKeyConstraintError") return "A referenced record was not found.";
  if (error?.name === "SequelizeTimeoutError") return "The database is busy. Please try again.";
  if (error?.name === "SequelizeDatabaseError") return "The request could not be completed. Please check the values entered.";
  return error?.message || "Unable to complete the request.";
}

function parseAmount(value, label) {
  const raw = String(value ?? "").trim();
  if (!raw) return "0";
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error(`${label} must have at most two decimal places.`);
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`${label} must be a positive amount.`);
  return raw;
}

function parseOptionalId(value) {
  const raw = clean(value, 20);
  if (!raw) return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Select a valid record.");
  return id;
}

function plain(record) {
  return record ? record.get({ plain: true }) : null;
}

async function findOrderReceipt(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) return null;

  const order = await Order.findByPk(id, {
    include: [
      { model: OrderItem, as: "items" },
      { model: Payment, as: "payment", required: false },
      { model: Customer, as: "customer", attributes: ["id", "name", "phone"], required: false },
      { model: User, as: "cashier", attributes: ["id", "full_name"], required: false }
    ]
  });
  return plain(order);
}

function receiptView(order) {
  return {
    order,
    items: order.items || [],
    payment: order.payment || null,
    canVoid: VOIDABLE_STATUSES.has(order.status)
  };
}

// Literal routes first; no catch-all /:id pattern in this module.
router.get("/", ...requirePosUser, asyncRoute(async (req, res) => {
  const [products, categories, customers] = await Promise.all([
    Product.findAll({
    where: { status: "active", is_archived: false },
    include: [{ model: Category, as: "category", attributes: ["id", "name"] }],
    order: [["name", "ASC"]],
    limit: PRODUCT_LIMIT
    }),
    Category.findAll({ where: { status: "active", is_archived: false }, order: [["name", "ASC"]] }),
    Customer.findAll({
      where: { status: "active", is_archived: false },
      attributes: ["id", "name", "phone"],
      order: [["name", "ASC"]],
      limit: PRODUCT_LIMIT
    })
  ]);

  let receipt = null;
  if (req.query.receipt !== undefined) {
    const order = await findOrderReceipt(req.query.receipt);
    if (!order) {
      req.flash("error_msg", "Order not found.");
      return res.redirect("/pos");
    }
    receipt = receiptView(order);
  }

  res.render("pos/index", {
    title: "Point of Sale | KitChain",
    receipt,
    categories: categories.map(plain),
    customers: customers.map(plain),
    taxRate: config.pos.taxRate,
    taxRateLabel: `${(config.pos.taxRate * 100).toFixed(2)}%`,
    products: products.map((product) => {
      const item = plain(product);
      const available = Boolean(item.availability) && Number(item.stock) > 0;
      return {
        ...item,
        inStock: available,
        categoryName: item.category?.name || "Uncategorized"
      };
    })
  });
}));

router.get("/reports", ...requirePosUser, asyncRoute(async (req, res) => {
  const filters = reportFilters(req);
  const where = orderReportWhere(filters);
  const parsedPage = Number(req.query.page);
  const requestedPage = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const [report, summary, count, cashiers] = await Promise.all([
    buildSalesReport({
      startDate: filters.startDate,
      endDate: filters.endDate,
      paymentMethod: filters.method,
      cashierId: filters.cashierId,
      status: filters.status
    }),
    reportSummary(filters),
    Order.count({
      where,
      distinct: true,
      include: [{ model: Payment, as: "payment", required: Boolean(filters.method), ...(filters.method ? { where: { method: filters.method } } : {}) }]
    }),
    User.findAll({ where: { role: ["admin", "manager", "cashier", "staff"] }, attributes: ["id", "full_name"], order: [["full_name", "ASC"]] })
  ]);
  const totalPages = Math.max(1, Math.ceil(count / REPORT_PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  const rows = await Order.findAll({
    where,
    include: [
      { model: OrderItem, as: "items", required: false },
      { model: Payment, as: "payment", required: Boolean(filters.method), ...(filters.method ? { where: { method: filters.method } } : {}) },
      { model: User, as: "cashier", attributes: ["id", "full_name"], required: false }
    ],
    order: [["created_at", "DESC"], ["id", "DESC"]],
    limit: REPORT_PAGE_SIZE,
    offset: (page - 1) * REPORT_PAGE_SIZE
  });
  Object.assign(report, summary);
  res.render("pos/reports", {
    title: "POS reports | KitChain",
    range: filters,
    report,
    filters,
    paymentMethods: [...PAYMENT_METHODS],
    cashiers: cashiers.map(plain),
    transactions: rows.map((record) => {
      const order = plain(record);
      return {
        ...order,
        displayCreatedAt: new Intl.DateTimeFormat("en-PH", {
          timeZone: config.timezone,
          dateStyle: "medium",
          timeStyle: "short"
        }).format(new Date(order.created_at))
      };
    }),
    pagination: {
      page,
      totalPages,
      count,
      hasPrev: page > 1,
      hasNext: page < totalPages,
      prevUrl: `/pos/reports?${reportParams(filters, page - 1)}`,
      nextUrl: `/pos/reports?${reportParams(filters, page + 1)}`
    },
    exportUrl: `/pos/reports.csv?${reportParams(filters)}`,
    timezone: config.timezone
  });
}));

router.get("/reports.csv", ...requirePosUser, asyncRoute(async (req, res) => {
  const filters = reportFilters(req);
  const rows = await Order.findAll({
    where: orderReportWhere(filters),
    include: [
      { model: OrderItem, as: "items", required: false },
      { model: Payment, as: "payment", required: Boolean(filters.method), ...(filters.method ? { where: { method: filters.method } } : {}) },
      { model: User, as: "cashier", attributes: ["id", "full_name"], required: false }
    ],
    order: [["created_at", "DESC"], ["id", "DESC"]]
  });
  const csvEscape = (value) => {
    let text = String(value ?? "");
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const lines = [["Date/time", "Invoice", "Items", "Subtotal", "Tax", "Discount", "Total", "Payment", "Cashier", "Status"]
    .map(csvEscape).join(",")];
  for (const record of rows) {
    const order = plain(record);
    lines.push([
      order.created_at,
      order.order_number,
      (order.items || []).map((item) => `${item.product_name} x ${item.quantity}`).join("; "),
      order.subtotal,
      order.tax,
      order.discount,
      order.total_amount,
      order.payment?.method,
      order.cashier?.full_name,
      order.status
    ].map(csvEscape).join(","));
  }
  res.type("text/csv; charset=utf-8");
  res.attachment("sales-transactions.csv");
  return res.send(`\uFEFF${lines.join("\r\n")}`);
}));

router.get("/receive", ...requireManager, asyncRoute(async (req, res) => {
  const [suppliers, products, movements] = await Promise.all([
    Supplier.findAll({ order: [["name", "ASC"]], limit: PRODUCT_LIMIT }),
    Product.findAll({
      where: { status: "active" },
      include: [{ model: Category, as: "category", attributes: ["id", "name"] }],
      order: [["name", "ASC"]],
      limit: PRODUCT_LIMIT
    }),
    StockMovement.findAll({
      where: { movement_type: "purchase" },
      include: [{ model: Product, as: "product", attributes: ["id", "name"] }],
      order: [["id", "DESC"]],
      limit: 10
    })
  ]);

  res.render("pos/receive", {
    title: "Receive stock | KitChain",
    suppliers: suppliers.map(plain),
    products: products.map((product) => {
      const item = plain(product);
      return { ...item, categoryName: item.category?.name || "Uncategorized" };
    }),
    movements: movements.map(plain)
  });
}));

router.post("/receive", ...requireManager, asyncRoute(async (req, res) => {
  try {
    const movement = await receiveStock({
      productId: req.body.productId,
      quantity: req.body.quantity,
      unitCost: req.body.unitCost,
      supplierId: req.body.supplierId,
      invoiceNumber: req.body.invoiceNumber,
      performedBy: req.user.id,
      req
    });
    req.flash("success_msg", `Stock updated for product #${movement.product_id}.`);
  } catch (error) {
    req.flash("error_msg", friendlyError(error));
  }
  return res.redirect("/pos/receive");
}));

router.post("/checkout", ...requirePosUser, asyncRoute(async (req, res) => {
  try {
    const items = parsePosItems(req.body);
    if (items.length === 0) throw new Error("Add at least one item to the cart.");

    const paymentMethod = clean(req.body.paymentMethod, 30) || "cash";
    if (!PAYMENT_METHODS.has(paymentMethod)) throw new Error("Unsupported payment method.");

    const discount = parseAmount(req.body.discount, "Discount");
    const discountType = clean(req.body.discountType, 20) || "amount";

    let customerId = parseOptionalId(req.body.customerId);
    if (customerId) {
      const customer = await Customer.findByPk(customerId);
      if (!customer || customer.status !== "active" || customer.is_archived) throw new Error("Customer not found or unavailable.");
    } else if (clean(req.body.customerPhone, 30)) {
      const customer = await findOrCreateCustomer({
        name: clean(req.body.customerName, 150) || "Walk-in",
        phone: clean(req.body.customerPhone, 30),
        email: clean(req.body.customerEmail, 255) || null
      });
      customerId = customer.id;
    }

    const { order } = await createOrder({
      items,
      customerId,
      cashierId: req.user.id,
      channel: "pos",
      paymentMethod,
      taxRate: config.pos.taxRate,
      discount,
      discountType,
      cashTendered: req.body.cashTendered,
      requireCashTendered: paymentMethod === "cash",
      notes: clean(req.body.notes, 1000) || null,
      performedBy: req.user.id,
      req
    });

    req.flash("success_msg", `Order ${order.order_number} placed successfully.`);
    return res.redirect(`/pos?receipt=${order.id}`);
  } catch (error) {
    req.flash("error_msg", friendlyError(error));
    return res.redirect("/pos");
  }
}));

router.get("/receipt/:id", ...requirePosUser, asyncRoute(async (req, res) => {
  const order = await findOrderReceipt(req.params.id);

  if (!order) {
    req.flash("error_msg", "Order not found.");
    return res.redirect("/pos/reports");
  }

  return res.redirect(`/pos?receipt=${order.id}`);
}));

router.post("/void/:id", ...requireAdmin, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  try {
    const order = await voidOrder({ orderId: id, performedBy: req.user.id, req });
    req.flash("success_msg", `Order ${order.order_number} was voided. Stock was restored.`);
  } catch (error) {
    req.flash("error_msg", friendlyError(error));
  }
  return res.redirect(`/pos/receipt/${req.params.id}`);
}));

router.post("/restore/:id", ...requireAdmin, asyncRoute(async (req, res) => {
  try {
    const order = await restoreOrder({ orderId: req.params.id, performedBy: req.user.id, req });
    req.flash("success_msg", `Order ${order.order_number} was restored and stock was deducted.`);
  } catch (error) {
    req.flash("error_msg", friendlyError(error));
  }
  return res.redirect(`/pos/receipt/${req.params.id}`);
}));

export default router;
