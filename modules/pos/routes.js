import { Router } from "express";
import {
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
import { requireCashier, requireStaff } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { createOrder, findOrCreateCustomer } from "../../services/checkout.js";
import { buildSalesReport, parsePosItems, receiveStock, voidOrder } from "../../services/pos.js";

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "POS management";
  next();
});

const PRODUCT_LIMIT = 500;
const PAYMENT_METHODS = new Set(["cash", "card", "digital", "gcash", "cash_on_delivery"]);
const VOIDABLE_STATUSES = new Set(["completed", "approved", "ready"]);

function clean(value, max = 150) {
  return String(value ?? "").trim().slice(0, max);
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function defaultRange() {
  const end = new Date();
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 29);
  return { startDate: isoDate(start), endDate: isoDate(end) };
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

function parseRate(value) {
  const raw = clean(value, 20);
  if (!raw) return 0;
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new Error("Tax rate must be between 0 and 1.");
  return Number(rate.toFixed(4));
}

function parseAmount(value, label) {
  const raw = clean(value, 20);
  if (!raw) return 0;
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`${label} must be a positive amount.`);
  return Number(amount.toFixed(2));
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

// Literal routes first; no catch-all /:id pattern in this module.
router.get("/", ...requireCashier, asyncRoute(async (req, res) => {
  const products = await Product.findAll({
    where: { status: "active", availability: true },
    include: [{ model: Category, as: "category", attributes: ["id", "name"] }],
    order: [["name", "ASC"]],
    limit: PRODUCT_LIMIT
  });

  res.render("pos/index", {
    title: "Point of Sale | KitChain",
    products: products.map((product) => {
      const item = plain(product);
      return {
        ...item,
        inStock: Number(item.stock) > 0,
        categoryName: item.category?.name || "Uncategorized"
      };
    })
  });
}));

router.get("/reports", ...requireCashier, asyncRoute(async (req, res) => {
  const fallback = defaultRange();
  let range = {
    startDate: clean(req.query.startDate, 10) || fallback.startDate,
    endDate: clean(req.query.endDate, 10) || fallback.endDate
  };
  let report;
  let reportError = null;

  try {
    report = await buildSalesReport(range);
  } catch (error) {
    reportError = friendlyError(error);
    range = fallback;
    report = await buildSalesReport(range);
  }

  res.render("pos/reports", {
    title: "POS reports | KitChain",
    range,
    report,
    reportError
  });
}));

router.get("/receive", ...requireStaff, asyncRoute(async (req, res) => {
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

router.post("/receive", ...requireStaff, asyncRoute(async (req, res) => {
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

router.post("/checkout", ...requireCashier, asyncRoute(async (req, res) => {
  try {
    const items = parsePosItems(req.body);
    if (items.length === 0) throw new Error("Add at least one item to the cart.");

    const paymentMethod = clean(req.body.paymentMethod, 30) || "cash";
    if (!PAYMENT_METHODS.has(paymentMethod)) throw new Error("Unsupported payment method.");

    const taxRate = parseRate(req.body.taxRate);
    const discount = parseAmount(req.body.discount, "Discount");

    let customerId = parseOptionalId(req.body.customerId);
    if (customerId) {
      const customer = await Customer.findByPk(customerId);
      if (!customer) throw new Error("Customer not found.");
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
      taxRate,
      discount,
      notes: clean(req.body.notes, 1000) || null,
      performedBy: req.user.id,
      req
    });

    req.flash("success_msg", `Order ${order.order_number} placed successfully.`);
    return res.redirect(`/pos/receipt/${order.id}`);
  } catch (error) {
    req.flash("error_msg", friendlyError(error));
    return res.redirect("/pos");
  }
}));

router.get("/receipt/:id", ...requireCashier, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const order = Number.isInteger(id)
    ? await Order.findByPk(id, {
        include: [
          { model: OrderItem, as: "items" },
          { model: Payment, as: "payment", required: false },
          { model: Customer, as: "customer", attributes: ["id", "name", "phone"], required: false },
          { model: User, as: "cashier", attributes: ["id", "full_name"], required: false }
        ]
      })
    : null;

  if (!order) {
    req.flash("error_msg", "Order not found.");
    return res.redirect("/pos/reports");
  }

  const view = plain(order);
  return res.render("pos/receipt", {
    title: `Receipt ${view.order_number} | KitChain`,
    order: view,
    items: view.items || [],
    payment: view.payment || null,
    canVoid: VOIDABLE_STATUSES.has(view.status)
  });
}));

router.post("/void/:id", ...requireCashier, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  try {
    const order = await voidOrder({ orderId: id, performedBy: req.user.id, req });
    req.flash("success_msg", `Order ${order.order_number} was voided. Stock was restored.`);
  } catch (error) {
    req.flash("error_msg", friendlyError(error));
  }
  return res.redirect(`/pos/receipt/${req.params.id}`);
}));

export default router;
