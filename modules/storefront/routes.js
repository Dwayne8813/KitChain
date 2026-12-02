import path from "node:path";
import { unlink } from "node:fs/promises";
import { Op } from "sequelize";
import { Router } from "express";

import {
  Cart,
  CartItem,
  Category,
  Customer,
  Order,
  OrderItem,
  Payment,
  PaymentVerificationHistory,
  Product,
  RequestStatusHistory,
  ServiceRequest,
  User,
  sequelize
} from "../../models/index.js";
import { getStorefrontSettings } from "../../models/system.js";
import { requireAdmin, requireAuth, requireCustomer, requireStaff } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { uploadReceipt } from "../../middleware/upload.js";
import { RECEIPT_DIR, resolvePaymentAsset } from "../../config/paths.js";
import { calculateOrderTotals, createOrder } from "../../services/checkout.js";
import {
  addToCart,
  getCart,
  removeFromCart,
  updateCart
} from "../../services/cart.js";
import { notifyUser, writeAudit } from "../../utils/audit.js";
import { config } from "../../config/env.js";
import { sendMail } from "../../utils/mailer.js";
import { allowedOrderStatuses, validateOrderTransition } from "../../services/orderLifecycle.js";
import { applyStockMovement } from "../../services/stock.js";

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "Ordering management";
  next();
});

const ORDER_STATUSES = [
  "pending",
  "approved",
  "preparing",
  "ready",
  "out_for_delivery",
  "completed",
  "cancelled",
  "rejected"
];
const BADGE_CLASSES = {
  pending: "bg-amber-100 text-amber-800",
  approved: "bg-sky-100 text-sky-800",
  preparing: "bg-indigo-100 text-indigo-800",
  ready: "bg-emerald-100 text-emerald-800",
  out_for_delivery: "bg-cyan-100 text-cyan-800",
  completed: "bg-emerald-100 text-emerald-800",
  cancelled: "bg-slate-200 text-slate-700",
  rejected: "bg-rose-100 text-rose-800",
  verified: "bg-emerald-100 text-emerald-800",
  failed: "bg-rose-100 text-rose-800",
  default: "bg-slate-100 text-slate-700"
};

function clean(value, max = 255) {
  return String(value ?? "").trim().slice(0, max);
}

function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function decorate(record, extra = {}) {
  const plain = record && typeof record.get === "function" ? record.get({ plain: true }) : record;
  return { ...plain, ...extra, statusClass: BADGE_CLASSES[plain?.status] || BADGE_CLASSES.default };
}

function decorateOrder(order) {
  const view = decorate(order);
  if (view.payment) {
    const statusLabel = view.payment.status === "verified"
      ? "Paid"
      : view.payment.status === "rejected"
        ? "Rejected"
        : view.payment.method === "cash_on_delivery"
          ? "Due on delivery"
          : "Pending verification";
    view.payment = {
      ...view.payment,
      statusLabel,
      statusClass: BADGE_CLASSES[view.payment.status] || BADGE_CLASSES.default
    };
  }
  return view;
}

function friendlyError(error) {
  if (!error) return "Something went wrong. Please try again.";
  if (error.name === "SequelizeUniqueConstraintError") {
    const field = error.errors?.[0]?.path;
    if (field === "reference_code") return "That reference code is already in use. Please use a different one.";
    if (field === "phone") return "That phone number is already registered. Please check your details.";
    return "A record with those details already exists. Please check and try again.";
  }
  if (error.name === "SequelizeValidationError") {
    return error.errors?.[0]?.message || "Please check the information you entered.";
  }
  if (String(error.name || "").startsWith("Sequelize")) return "We could not save your changes. Please try again.";
  return error.message || "Something went wrong. Please try again.";
}

function fail(req, res, error, redirectTo) {
  req.flash("error_msg", friendlyError(error));
  return res.redirect(redirectTo);
}

function notFound(res, message = "We could not find that record.") {
  return res.status(404).render("error", {
    title: "Not found | KitChain",
    message,
    status: 404
  });
}

function forbidden(res) {
  return res.status(403).render("error", {
    title: "Access denied | KitChain",
    message: "You do not have permission to view this page.",
    status: 403
  });
}

async function cartView(req) {
  const lines = (await getCart(req.user.id)).map((line) => ({
    ...line,
    lineTotal: line.product ? multiplyMoney(line.product.price, line.quantity) : "0.00"
  }));
  const subtotalCents = lines.reduce((total, line) => total + moneyToCents(line.lineTotal), 0n);
  const subtotal = centsToMoney(subtotalCents);
  return {
    lines,
    subtotal,
    cartCount: lines.reduce((total, line) => total + line.quantity, 0),
    hasUnavailableItems: lines.some((line) => !line.available)
  };
}

async function customerForUser({ userId, name, phone, email, transaction }) {
  let customer = await Customer.findOne({
    where: { user_id: userId },
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (customer) {
    const phoneOwner = await Customer.findOne({
      where: { phone },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (phoneOwner && phoneOwner.id !== customer.id) {
      throw new Error("That contact number is associated with another account.");
    }
    if (customer.status !== "active" || customer.is_archived) {
      throw new Error("That customer account is not available.");
    }
    await customer.update({ name, phone, email }, { transaction });
    return customer;
  }

  customer = await Customer.findOne({ where: { phone }, transaction, lock: transaction.LOCK.UPDATE });
  if (customer?.user_id && customer.user_id !== userId) {
    throw new Error("That contact number is associated with another account.");
  }
  if (!customer) {
    return Customer.create({ name, phone, email, user_id: userId }, { transaction });
  }
  if (customer.status !== "active" || customer.is_archived) {
    throw new Error("That customer account is not available.");
  }
  await customer.update({ name, email, user_id: userId }, { transaction });
  return customer;
}

function moneyToCents(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? "").trim());
  if (!match) throw new Error("Invalid product price.");
  return BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0") || "0");
}

function centsToMoney(value) {
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function multiplyMoney(value, quantity) {
  return centsToMoney(moneyToCents(value) * BigInt(quantity));
}

function requireStoreCustomer(req, res, next) {
  if (!req.session?.userId) {
    const productId = parseId(req.body?.productId);
    req.session.returnTo = productId ? `/menu/${productId}` : req.originalUrl;
    return res.redirect("/login");
  }
  return requireCustomer[1](req, res, next);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

async function restoreOrderStock(order, userId, transaction) {
  const items = await OrderItem.findAll({ where: { order_id: order.id }, transaction });
  for (const item of items) {
    if (!item.product_id) continue;
    await applyStockMovement({
      productId: item.product_id,
      movementType: "return",
      quantity: item.quantity,
      unitCost: null,
      referenceType: "Order",
      referenceId: order.id,
      performedBy: userId,
      note: `Stock restored after order ${order.order_number} was ${order.status}.`,
      transaction
    });
  }
}

async function discardReceipt(req) {
  if (!req.file?.path) return;
  try {
    await unlink(req.file.path);
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[upload] Could not remove payment receipt:", error.message);
  }
}

async function checkoutFail(req, res, message) {
  await discardReceipt(req);
  req.flash("error_msg", message);
  return res.redirect("/checkout");
}

router.get(
  "/payment-assets/gcash-qr",
  requireAuth,
  asyncRoute(async (_req, res) => {
    const settings = await getStorefrontSettings();
    const filePath = resolvePaymentAsset(settings.gcash_qr_image);
    if (!filePath) return notFound(res, "The GCash QR image is not configured.");
    return res.sendFile(filePath, {
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }
    });
  })
);

/* ------------------------------- Menu ---------------------------------- */

router.get(
  "/menu",
  asyncRoute(async (req, res) => {
    const storeSettings = await getStorefrontSettings();
    const hiddenIds = new Set(storeSettings.hidden_product_ids.map(Number).filter((id) => Number.isSafeInteger(id)));
    const featuredIds = new Set(storeSettings.featured_product_ids.map(Number).filter((id) => Number.isSafeInteger(id)));
    const featuredCategoryIds = new Set(
      storeSettings.featured_category_ids.map(Number).filter((id) => Number.isSafeInteger(id))
    );

    const categoryId = parseId(req.query.category);
    const query = clean(req.query.q, 100);
    const where = { status: "active", availability: true, is_archived: false, stock: { [Op.gt]: 0 } };
    if (hiddenIds.size > 0) where.id = { [Op.notIn]: [...hiddenIds] };
    if (categoryId) where.category_id = categoryId;
    if (query) {
      where[Op.or] = [{ name: { [Op.substring]: query } }, { description: { [Op.substring]: query } }];
    }

    const [foundProducts, foundCategories] = await Promise.all([
      Product.findAll({
        where,
        include: [{
          model: Category,
          as: "category",
          attributes: ["id", "name"],
          where: { status: "active", is_archived: false },
          required: true
        }],
        order: [["name", "ASC"]]
      }),
      Category.findAll({ where: { status: "active", is_archived: false }, order: [["name", "ASC"]] })
    ]);

    const products = foundProducts
      .map((product) => {
        const plain = product.get({ plain: true });
        return { ...plain, isFeatured: featuredIds.has(product.id) };
      })
      .sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured) || a.name.localeCompare(b.name));
    const categories = foundCategories
      .map((category) => ({
        ...category.get({ plain: true }),
        isFeatured: featuredCategoryIds.has(category.id)
      }))
      .sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured) || a.name.localeCompare(b.name));

    res.render("storefront/menu", {
      title: "Menu | KitChain",
      storeSettings,
      products,
      categories,
      selectedCategory: categoryId,
      query,
      cartCount: req.user?.role === "customer" ? (await getCart(req.user.id)).reduce((count, item) => count + item.quantity, 0) : 0
    });
  })
);

router.get(
  "/menu/:id",
  asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const settings = await getStorefrontSettings();
    const hiddenIds = settings.hidden_product_ids.map(Number);
    const product = id && !hiddenIds.includes(id)
      ? await Product.findOne({
          where: { id, status: "active", availability: true, is_archived: false, stock: { [Op.gt]: 0 } },
          include: [{
            model: Category,
            as: "category",
            where: { status: "active", is_archived: false },
            required: true
          }]
        })
      : null;
    if (!product) return notFound(res, "That menu item is unavailable.");
    return res.render("storefront/product", {
      title: `${product.name} | KitChain`,
      product: product.get({ plain: true })
    });
  })
);

/* ------------------------------- Cart ---------------------------------- */

router.get(
  "/cart",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    const view = await cartView(req);
    res.render("storefront/cart", { title: "Your cart | KitChain", ...view });
  })
);

router.post(
  "/cart/add",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    try {
      await addToCart(req.user.id, req.body.productId, req.body.quantity ?? 1);
      await writeAudit({
        req,
        userId: req.user.id,
        action: "CART_ITEM_ADDED",
        entityType: "Product",
        entityId: parseId(req.body.productId) || null,
        details: { quantity: req.body.quantity ?? 1 }
      });
      req.flash("success_msg", "Added to your cart.");
      return res.redirect(`/menu/${parseId(req.body.productId) || ""}`);
    } catch (error) {
      return fail(req, res, error, "/menu");
    }
  })
);

router.post(
  "/cart/update",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    try {
      await updateCart(req.user.id, req.body.productId, req.body.quantity);
      await writeAudit({
        req,
        userId: req.user.id,
        action: "CART_ITEM_UPDATED",
        entityType: "Product",
        entityId: parseId(req.body.productId) || null,
        details: { quantity: req.body.quantity }
      });
      req.flash("success_msg", "Cart updated.");
      return res.redirect("/cart");
    } catch (error) {
      return fail(req, res, error, "/cart");
    }
  })
);

router.post(
  "/cart/remove",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    try {
      await removeFromCart(req.user.id, req.body.productId);
      await writeAudit({
        req,
        userId: req.user.id,
        action: "CART_ITEM_REMOVED",
        entityType: "Product",
        entityId: parseId(req.body.productId) || null
      });
      req.flash("success_msg", "Item removed from your cart.");
      return res.redirect("/cart");
    } catch (error) {
      return fail(req, res, error, "/cart");
    }
  })
);

/* ----------------------------- Checkout -------------------------------- */

router.get(
  "/checkout",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    const view = await cartView(req);
    if (view.lines.length === 0) {
      req.flash("error_msg", "Your cart is empty.");
      return res.redirect("/cart");
    }
    if (view.hasUnavailableItems) {
      req.flash("error_msg", "Remove unavailable items from your cart before checkout.");
      return res.redirect("/cart");
    }
    const [customer, storeSettings] = await Promise.all([
      Customer.findOne({ where: { user_id: req.user.id } }),
      getStorefrontSettings()
    ]);
    const estimatedTotals = calculateOrderTotals(
      view.lines.map((line) => ({ unitPrice: line.product.price, quantity: line.quantity })),
      { taxRate: config.ecommerce.taxRate, serviceCharge: config.ecommerce.serviceCharge }
    );
    return res.render("storefront/checkout", {
      title: "Checkout | KitChain",
      ...view,
      customer,
      storeSettings,
      gcashQrAvailable: Boolean(resolvePaymentAsset(storeSettings.gcash_qr_image)),
      estimatedTotals,
      deliveryFee: config.ecommerce.deliveryFee
    });
  })
);

router.post(
  "/checkout",
  requireStoreCustomer,
  uploadReceipt,
  asyncRoute(async (req, res) => {
    const view = await cartView(req);
    if (view.lines.length === 0) {
      await discardReceipt(req);
      req.flash("error_msg", "Your cart is empty.");
      return res.redirect("/cart");
    }

    const name = clean(req.body.name, 150);
    const phone = clean(req.body.phone, 30);
    const orderType = clean(req.body.orderType, 20);
    const paymentMethod = clean(req.body.paymentMethod, 30);
    const termsAccepted = ["on", "1", "true"].includes(String(req.body.terms || "").toLowerCase());
    const deliveryAddress = clean(req.body.deliveryAddress, 500);
    const notes = clean(req.body.notes, 1000);
    const referenceCode = clean(req.body.referenceCode, 100);

    if (!termsAccepted) {
      return checkoutFail(req, res, "Please accept the terms before placing your order.");
    }
    if (!name || !phone || !/^[+0-9][0-9()+\-\s]{6,29}$/.test(phone)) {
      return checkoutFail(req, res, "Please enter your name and a valid contact number.");
    }
    if (!["pickup", "delivery"].includes(orderType)) {
      return checkoutFail(req, res, "Please choose pickup or delivery.");
    }
    if (!["gcash", "cash_on_delivery"].includes(paymentMethod)) {
      return checkoutFail(req, res, "Please choose a valid payment method.");
    }
    if (orderType === "delivery" && deliveryAddress.length < 8) {
      return checkoutFail(req, res, "Please enter a delivery address of at least 8 characters.");
    }
    if (view.hasUnavailableItems) {
      return checkoutFail(req, res, "Remove unavailable items from your cart before checkout.");
    }
    if (paymentMethod === "gcash" && !referenceCode) {
      return checkoutFail(req, res, "Enter the GCash payment reference number.");
    }

    let order;
    try {
      ({ order } = await sequelize.transaction(async (transaction) => {
        const user = await User.findByPk(req.user.id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!user || user.status !== "active") {
          throw new Error("Your account is not active. Please contact support.");
        }
        const cart = await Cart.findOne({
          where: { user_id: user.id, status: "active" },
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        if (!cart) throw new Error("Your cart is empty.");
        const cartItems = await CartItem.findAll({
          where: { cart_id: cart.id },
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        if (cartItems.length === 0) throw new Error("Your cart is empty.");

        const customer = await customerForUser({
          name,
          phone,
          email: user.email,
          userId: user.id,
          transaction
        });

        const result = await createOrder({
          items: cartItems.map((item) => ({ productId: item.product_id, quantity: item.quantity })),
          customerId: customer.id,
          cashierId: null,
          channel: orderType === "delivery" ? "delivery" : "online",
          orderType,
          paymentMethod,
          taxRate: config.ecommerce.taxRate,
          deliveryFee: orderType === "delivery" ? config.ecommerce.deliveryFee : "0.00",
          serviceCharge: config.ecommerce.serviceCharge,
          discount: 0,
          notes: notes || null,
          deliveryAddress: orderType === "delivery" ? deliveryAddress : null,
          contactNumber: phone,
          termsAccepted: true,
          initialStatus: "pending",
          performedBy: user.id,
          req,
          existingTransaction: transaction,
          requireActiveCategory: true
        });
        if (paymentMethod === "gcash") {
          await result.payment.update({
            reference_code: referenceCode,
            receipt_image: req.file?.filename || null
          }, { transaction });
        }
        await cart.update({ status: "closed", active_user_id: null }, { transaction });
        await Cart.create({ user_id: user.id, status: "active", active_user_id: user.id }, { transaction });
        return result;
      }));
    } catch (error) {
      await discardReceipt(req);
      return fail(req, res, error, "/checkout");
    }

    if (paymentMethod !== "gcash") await discardReceipt(req);
    let mailSent = false;
    try {
      const purchasedItems = await OrderItem.findAll({ where: { order_id: order.id }, order: [["id", "ASC"]] });
      const mailItems = purchasedItems.map((item) =>
        `<li>${escapeHtml(item.product_name)} × ${item.quantity} — ₱${escapeHtml(item.subtotal)}</li>`
      ).join("");
      mailSent = await sendMail({
        to: req.user.email,
        subject: `KitChain order ${order.order_number} received`,
        text: `Your order ${order.order_number} was received. Subtotal: ₱${order.subtotal}; tax: ₱${order.tax}; delivery fee: ₱${order.delivery_fee}; service charge: ₱${order.service_charge}; total: ₱${order.total_amount}.`,
        html: `<p>Your order <strong>${escapeHtml(order.order_number)}</strong> was received.</p><ul>${mailItems}</ul><p>Subtotal: ₱${escapeHtml(order.subtotal)}<br>Tax: ₱${escapeHtml(order.tax)}<br>Delivery fee: ₱${escapeHtml(order.delivery_fee)}<br>Service charge: ₱${escapeHtml(order.service_charge)}<br><strong>Total: ₱${escapeHtml(order.total_amount)}</strong></p>`
      });
    } catch (error) {
      console.error("[mail] Order confirmation preparation failed:", error.message);
    }
    if (mailSent) {
      req.flash("success_msg", `Order ${order.order_number} was placed successfully.`);
    } else {
      req.flash("error_msg", `Order ${order.order_number} was placed, but the confirmation email could not be sent.`);
    }
    return res.redirect(`/orders/${order.id}`);
  })
);

/* ------------------------------- Orders -------------------------------- */

router.get(
  "/orders",
  requireCustomer,
  asyncRoute(async (req, res) => {
    const customer = await Customer.findOne({ where: { user_id: req.user.id } });
    const [foundOrders, foundRequests] = customer
      ? await Promise.all([
          Order.findAll({
            where: { customer_id: customer.id },
            include: [{ model: Payment, as: "payment" }],
            order: [["created_at", "DESC"]]
          }),
          ServiceRequest.findAll({ where: { customer_id: customer.id }, order: [["created_at", "DESC"]] })
        ])
      : [[], []];

    res.render("storefront/orders", {
      title: "My orders | KitChain",
      customer,
      orders: foundOrders.map((order) => decorate(order)),
      requests: foundRequests.map((request) => decorate(request))
    });
  })
);

router.get(
  "/orders/:id",
  requireAuth,
  asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const order = id
      ? await Order.findByPk(id, {
          include: [
            { model: OrderItem, as: "items", order: [["id", "ASC"]] },
            { model: Payment, as: "payment" },
            { model: Customer, as: "customer" }
          ]
        })
      : null;
    if (!order) return notFound(res, "That order does not exist.");

    const isStaff = ["admin", "manager", "staff"].includes(req.user.role);
    if (!isStaff && order.customer?.user_id !== req.user.id) return forbidden(res);

    const view = decorate(order, { items: (order.items || []).map((item) => item.get({ plain: true })) });
    return res.render("storefront/order", {
      title: `Order ${order.order_number} | KitChain`,
      order: view,
      isStaff,
      canCancel: req.user.role === "customer" && order.status === "pending"
    });
  })
);

/* ---------------------------- Service requests -------------------------- */

router.get(
  "/requests/new",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    const customer = await Customer.findOne({ where: { user_id: req.user.id } });
    res.render("storefront/request-form", {
      title: "Request catering or delivery | KitChain",
      requestType: ["catering", "delivery"].includes(clean(req.query.type, 20)) ? clean(req.query.type, 20) : "catering",
      customer: customer || { name: req.user.full_name, phone: req.user.phone, email: req.user.email }
    });
  })
);

router.post(
  "/requests",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    const requestType = clean(req.body.requestType, 20);
    const name = clean(req.body.customerName, 150);
    const phone = clean(req.body.contactNumber, 30);
    const email = clean(req.body.email, 255).toLowerCase() || req.user.email;
    const details = clean(req.body.details, 2000);
    const guestCount = parseId(req.body.guestCount);
    const eventDate = clean(req.body.eventDate, 10);
    const eventTime = clean(req.body.eventTime, 5);
    const eventLocation = clean(req.body.eventLocation, 500);
    const deliveryAddress = clean(req.body.deliveryAddress, 500);
    const requestedDate = clean(req.body.requestedDate, 10);
    const preferredTime = clean(req.body.preferredTime, 5);

    if (!["catering", "delivery"].includes(requestType)) {
      req.flash("error_msg", "Please choose catering or delivery.");
      return res.redirect("/requests/new");
    }
    if (!name || !/^[+0-9][0-9()+\-\s]{6,29}$/.test(phone) || !details) {
      req.flash("error_msg", "Please enter your name, a valid contact number, and request details.");
      return res.redirect("/requests/new");
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      req.flash("error_msg", "Please enter a valid email address.");
      return res.redirect("/requests/new");
    }
    if (requestType === "catering" &&
        (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 10000 ||
         !/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || !/^\d{2}:\d{2}$/.test(eventTime) || !eventLocation)) {
      req.flash("error_msg", "Catering requests need an event date, time, location, and guest count from 1 to 10,000.");
      return res.redirect("/requests/new");
    }
    if (requestType === "delivery" &&
        (deliveryAddress.length < 8 || !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate) || !/^\d{2}:\d{2}$/.test(preferredTime))) {
      req.flash("error_msg", "Delivery requests need an address of at least 8 characters, date, and preferred time.");
      return res.redirect("/requests/new");
    }

    try {
      const serviceRequest = await sequelize.transaction(async (transaction) => {
        const customer = await customerForUser({
          name,
          phone,
          email,
          userId: req.user.id,
          transaction
        });
        const created = await ServiceRequest.create({
          customer_id: customer.id,
          request_type: requestType,
          customer_name: name,
          contact_number: phone,
          email,
          event_date: requestType === "catering" ? eventDate : null,
          event_time: requestType === "catering" ? eventTime : null,
          event_location: requestType === "catering" ? eventLocation : null,
          guest_count: requestType === "catering" ? guestCount : null,
          delivery_address: requestType === "delivery" ? deliveryAddress : null,
          requested_date: requestType === "delivery" ? requestedDate : null,
          preferred_time: requestType === "delivery" ? preferredTime : null,
          details,
          special_instructions: clean(req.body.specialInstructions, 1000) || null,
          status: "pending"
        }, { transaction });
        await RequestStatusHistory.create({
          service_request_id: created.id,
          previous_status: null,
          status: "pending",
          changed_by: req.user.id
        }, { transaction });
        await writeAudit({
          req,
          userId: req.user.id,
          action: "SERVICE_REQUEST_CREATED",
          entityType: "ServiceRequest",
          entityId: created.id,
          details: { request_type: requestType },
          transaction
        });
        await notifyUser(
          req.user.id,
          "Request received",
          `Your ${requestType} request was received.`,
          "/requests",
          transaction
        );
        return created;
      });
      req.flash("success_msg", "Your request has been submitted. We will contact you soon.");
      return res.redirect("/requests");
    } catch (error) {
      return fail(req, res, error, "/requests/new");
    }
  })
);

router.get(
  "/requests",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    const customer = await Customer.findOne({ where: { user_id: req.user.id } });
    const requests = customer
      ? await ServiceRequest.findAll({
          where: { customer_id: customer.id },
          include: [{ model: RequestStatusHistory, as: "history", separate: true, order: [["created_at", "ASC"]] }],
          order: [["created_at", "DESC"]]
        })
      : [];
    res.render("storefront/requests", {
      title: "My requests | KitChain",
      requests: requests.map((request) => decorate(request))
    });
  })
);

router.post(
  "/requests/:id/cancel",
  requireStoreCustomer,
  asyncRoute(async (req, res) => {
    try {
      await sequelize.transaction(async (transaction) => {
        const customer = await Customer.findOne({
          where: { user_id: req.user.id },
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        const id = parseId(req.params.id);
        const request = id && customer
          ? await ServiceRequest.findOne({
              where: { id, customer_id: customer.id },
              transaction,
              lock: transaction.LOCK.UPDATE
            })
          : null;
        if (!request) throw new Error("That request could not be found.");
        if (request.status !== "pending") throw new Error("Only pending requests can be cancelled.");
        await request.update({ status: "cancelled" }, { transaction });
        await RequestStatusHistory.create({
          service_request_id: request.id,
          previous_status: "pending",
          status: "cancelled",
          changed_by: req.user.id
        }, { transaction });
        await writeAudit({
          req,
          userId: req.user.id,
          action: "SERVICE_REQUEST_CANCELLED",
          entityType: "ServiceRequest",
          entityId: request.id,
          transaction
        });
        await notifyUser(req.user.id, "Request cancelled", "Your service request was cancelled.", "/requests", transaction);
      });
      req.flash("success_msg", "Request cancelled.");
    } catch (error) {
      req.flash("error_msg", friendlyError(error));
    }
    return res.redirect("/requests");
  })
);

router.get(
  "/admin/requests",
  requireStaff,
  asyncRoute(async (req, res) => {
    const where = req.user.role === "admin" ? {} : { status: "approved" };
    const requests = await ServiceRequest.findAll({
      where,
      include: [
        { model: Customer, as: "customer" },
        { model: RequestStatusHistory, as: "history", separate: true, order: [["created_at", "ASC"]] }
      ],
      order: [["created_at", "DESC"]]
    });
    return res.render("storefront/admin-requests", {
      title: "Service requests | KitChain",
      requests: requests.map((request) => decorate(request)),
      isAdmin: req.user.role === "admin"
    });
  })
);

router.post(
  "/admin/requests/:id/status",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const nextStatus = clean(req.body.status, 20);
    const reason = clean(req.body.reason, 1000);
    if (nextStatus === "rejected" && reason.length < 5) {
      req.flash("error_msg", "A rejection reason must be at least 5 characters.");
      return res.redirect("/admin/requests");
    }
    const transitions = {
      pending: ["approved", "rejected", "cancelled"],
      approved: ["completed", "cancelled"]
    };
    try {
      const result = await sequelize.transaction(async (transaction) => {
        const request = id
          ? await ServiceRequest.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
          : null;
        if (!request) throw new Error("That request could not be found.");
        if (!transitions[request.status]?.includes(nextStatus)) {
          throw new Error(`Cannot change a ${request.status} request to ${nextStatus || "that status"}.`);
        }
        const previousStatus = request.status;
        await request.update({
          status: nextStatus,
          rejection_reason: nextStatus === "rejected" ? reason : null,
          reviewed_by: req.user.id,
          reviewed_at: new Date()
        }, { transaction });
        await RequestStatusHistory.create({
          service_request_id: request.id,
          previous_status: previousStatus,
          status: nextStatus,
          changed_by: req.user.id,
          reason: reason || null
        }, { transaction });
        await writeAudit({
          req,
          userId: req.user.id,
          action: "SERVICE_REQUEST_STATUS_UPDATED",
          entityType: "ServiceRequest",
          entityId: request.id,
          details: { from: previousStatus, to: nextStatus, reason: reason || null },
          transaction
        });
        const customer = await Customer.findByPk(request.customer_id, { transaction });
        if (customer?.user_id) {
          await notifyUser(
            customer.user_id,
            "Service request updated",
            `Your ${request.request_type} request is now ${nextStatus}.`,
            "/requests",
            transaction
          );
        }
        return { request, customer };
      });
      if (result.request.email) {
        await sendMail({
          to: result.request.email,
          subject: `KitChain ${result.request.request_type} request ${nextStatus}`,
          text: `Your request is now ${nextStatus}.${reason ? ` Reason: ${reason}` : ""}`
        });
      }
      req.flash("success_msg", `Request updated to ${nextStatus}.`);
    } catch (error) {
      req.flash("error_msg", friendlyError(error));
    }
    return res.redirect("/admin/requests");
  })
);

/* ---------------------------- Admin: orders ----------------------------- */

router.get(
  "/admin/orders",
  requireStaff,
  asyncRoute(async (req, res) => {
    const status = clean(req.query.status, 40);
    const activeStatus = ORDER_STATUSES.includes(status) ? status : "";
    const where = req.user.role === "admin"
      ? (activeStatus ? { status: activeStatus } : {})
      : {
          channel: { [Op.ne]: "pos" },
          status: activeStatus
            ? activeStatus
            : ["approved", "preparing", "ready", "out_for_delivery"]
        };
    const orders = await Order.findAll({
      where,
      include: [
        { model: Customer, as: "customer" },
        {
          model: Payment,
          as: "payment",
          include: [{
            model: PaymentVerificationHistory,
            as: "verificationHistory",
            include: [{ model: User, as: "changedBy", attributes: ["id", "full_name"], required: false }]
          }]
        }
      ],
      order: [["created_at", "DESC"]]
    });
    res.render("storefront/admin-orders", {
      title: "Order management | KitChain",
      orders: orders.map((order) => {
        const view = decorateOrder(order);
        view.allowedNextStatuses = allowedOrderStatuses(view, req.user.role);
        return view;
      }),
      statuses: ORDER_STATUSES,
      activeStatus
    });
  })
);

router.post(
  "/admin/orders/:id/status",
  requireStaff,
  asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const nextStatus = clean(req.body.status, 40);
    try {
      const changed = await sequelize.transaction(async (transaction) => {
        const order = id
          ? await Order.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
          : null;
        if (!order) throw new Error("That order does not exist.");
        const payment = await Payment.findOne({
          where: { order_id: order.id },
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        validateOrderTransition(order, nextStatus, { role: req.user.role, payment });
        const previousStatus = order.status;
        await order.update({ status: nextStatus, reviewed_by: req.user.id, reviewed_at: new Date() }, { transaction });
        if (order.channel !== "pos" && ["rejected", "cancelled"].includes(nextStatus)) {
          await restoreOrderStock(order, req.user.id, transaction);
        }
        const customer = order.customer_id
          ? await Customer.findByPk(order.customer_id, { transaction })
          : null;
        await writeAudit({
          req,
          userId: req.user.id,
          action: "ORDER_STATUS_UPDATED",
          entityType: "Order",
          entityId: order.id,
          details: { from: previousStatus, to: nextStatus, order_number: order.order_number },
          transaction
        });
        if (customer?.user_id) {
          await notifyUser(
            customer.user_id,
            "Order status updated",
            `Your order ${order.order_number} is now ${nextStatus.replaceAll("_", " ")}.`,
            `/orders/${order.id}`,
            transaction
          );
        }
        return { orderNumber: order.order_number, status: nextStatus, email: customer?.email || null };
      });
      if (changed.email) {
        await sendMail({
          to: changed.email,
          subject: `KitChain order ${changed.status.replaceAll("_", " ")}`,
          text: `Your order ${changed.orderNumber} is now ${changed.status.replaceAll("_", " ")}.`
        });
      }
      req.flash("success_msg", `Order ${changed.orderNumber} is now ${changed.status.replaceAll("_", " ")}.`);
      return res.redirect("/admin/orders");
    } catch (error) {
      return fail(req, res, error, "/admin/orders");
    }
  })
);

router.post(
  "/orders/:id/cancel",
  requireCustomer,
  asyncRoute(async (req, res) => {
    try {
      const cancelled = await sequelize.transaction(async (transaction) => {
        const customer = await Customer.findOne({
          where: { user_id: req.user.id },
          transaction
        });
        const id = parseId(req.params.id);
        const order = id && customer
          ? await Order.findOne({
              where: { id, customer_id: customer.id },
              transaction,
              lock: transaction.LOCK.UPDATE
            })
          : null;
        if (!order) throw new Error("That order could not be found.");
        if (order.status !== "pending") throw new Error("Only pending orders can be cancelled by the customer.");
        await order.update({ status: "cancelled" }, { transaction });
        await restoreOrderStock(order, req.user.id, transaction);
        await writeAudit({
          req,
          userId: req.user.id,
          action: "CUSTOMER_ORDER_CANCELLED",
          entityType: "Order",
          entityId: order.id,
          details: { order_number: order.order_number },
          transaction
        });
        await notifyUser(
          req.user.id,
          "Order cancelled",
          `Your order ${order.order_number} was cancelled.`,
          `/orders/${order.id}`,
          transaction
        );
        return order.order_number;
      });
      req.flash("success_msg", `Order ${cancelled} was cancelled.`);
    } catch (error) {
      req.flash("error_msg", friendlyError(error));
    }
    return res.redirect("/orders");
  })
);

/* --------------------------- Admin: payments ---------------------------- */

router.get(
  "/admin/payments/:id/receipt",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const payment = id ? await Payment.findByPk(id) : null;
    if (!payment?.receipt_image) return notFound(res, "No receipt is attached to that payment.");
    const filename = path.basename(payment.receipt_image);
    if (filename !== payment.receipt_image || filename.includes("..")) return notFound(res, "Invalid receipt path.");
    return res.sendFile(path.join(RECEIPT_DIR, filename), {
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }
    });
  })
);

function reviewPayment(action) {
  return asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const status = action === "verified" ? "verified" : "rejected";
    const remarks = clean(req.body.remarks, 1000);
    if (action === "rejected" && remarks.length < 5) {
      req.flash("error_msg", "A rejection reason must be at least 5 characters.");
      return res.redirect("/admin/orders");
    }

    try {
      const result = await sequelize.transaction(async (transaction) => {
        const paymentReference = id
          ? await Payment.findByPk(id, { transaction, attributes: ["id", "order_id"] })
          : null;
        if (!paymentReference) throw new Error("That payment does not exist.");
        const order = await Order.findByPk(paymentReference.order_id, { transaction, lock: transaction.LOCK.UPDATE });
        const payment = await Payment.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!payment || payment.order_id !== order?.id) throw new Error("That payment does not exist.");
        if (payment.method !== "gcash" || payment.status !== "pending") {
          throw new Error("Only pending GCash payments can be verified or rejected.");
        }
        await payment.update({
          status,
          verified_by: req.user.id,
          verified_at: new Date(),
          remarks: remarks || null
        }, { transaction });
        await PaymentVerificationHistory.create({
          payment_id: payment.id,
          action: status,
          reason: remarks || null,
          changed_by: req.user.id,
          ip_address: req.ip || null
        }, { transaction });
        const customer = order?.customer_id
          ? await Customer.findByPk(order.customer_id, { transaction })
          : null;
        await writeAudit({
          req,
          userId: req.user.id,
          action: action === "verified" ? "PAYMENT_VERIFIED" : "PAYMENT_REJECTED",
          entityType: "Payment",
          entityId: payment.id,
          details: { order_id: payment.order_id, status, remarks },
          transaction
        });
        if (customer?.user_id) {
          await notifyUser(
            customer.user_id,
            status === "verified" ? "Payment verified" : "Payment rejected",
            `The payment for order ${order.order_number} was ${status}.`,
            `/orders/${payment.order_id}`,
            transaction
          );
        }
        return { orderNumber: order?.order_number || payment.order_id, customer };
      });
      if (result.customer?.email) {
        await sendMail({
          to: result.customer.email,
          subject: `KitChain payment ${status}`,
          text: `Your payment for order ${result.orderNumber} was ${status}${remarks ? `: ${remarks}` : "."}`
        });
      }
      req.flash("success_msg", `Payment ${status}.`);
      return res.redirect("/admin/orders");
    } catch (error) {
      return fail(req, res, error, "/admin/orders");
    }
  });
}

router.post("/admin/payments/:id/verify", requireAdmin, reviewPayment("verified"));
router.post("/admin/payments/:id/reject", requireAdmin, reviewPayment("rejected"));

router.post(
  "/admin/payments/:id/collect",
  requireAdmin,
  asyncRoute(async (req, res) => {
    try {
      const customer = await sequelize.transaction(async (transaction) => {
        const id = parseId(req.params.id);
        const paymentReference = id
          ? await Payment.findByPk(id, { transaction, attributes: ["id", "order_id"] })
          : null;
        if (!paymentReference) throw new Error("That payment does not exist.");
        const order = await Order.findByPk(paymentReference.order_id, { transaction, lock: transaction.LOCK.UPDATE });
        const payment = await Payment.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!payment || payment.order_id !== order?.id ||
            payment.method !== "cash_on_delivery" || payment.status !== "pending") {
          throw new Error("Only pending cash-on-delivery payments can be marked collected.");
        }
        await payment.update({
          status: "verified",
          verified_by: req.user.id,
          verified_at: new Date(),
          remarks: "Cash collected on delivery."
        }, { transaction });
        await PaymentVerificationHistory.create({
          payment_id: payment.id,
          action: "collected",
          reason: "Cash collected on delivery.",
          changed_by: req.user.id,
          ip_address: req.ip || null
        }, { transaction });
        await writeAudit({
          req,
          userId: req.user.id,
          action: "COD_PAYMENT_COLLECTED",
          entityType: "Payment",
          entityId: payment.id,
          details: { order_id: payment.order_id },
          transaction
        });
        const customerRecord = order?.customer_id
          ? await Customer.findByPk(order.customer_id, { transaction })
          : null;
        if (customerRecord?.user_id) {
          await notifyUser(
            customerRecord.user_id,
            "Cash payment collected",
            `Cash for order ${order.order_number} was collected.`,
            `/orders/${order.id}`,
            transaction
          );
        }
        return customerRecord;
      });
      if (customer?.email) {
        await sendMail({
          to: customer.email,
          subject: "KitChain cash payment collected",
          text: "Your cash-on-delivery payment has been recorded as collected."
        });
      }
      req.flash("success_msg", "Cash collection recorded.");
    } catch (error) {
      req.flash("error_msg", friendlyError(error));
    }
    return res.redirect("/admin/orders");
  })
);

export default router;
