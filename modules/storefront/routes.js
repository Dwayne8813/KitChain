import path from "node:path";
import { unlink } from "node:fs/promises";
import { Op } from "sequelize";
import { Router } from "express";

import {
  Category,
  Customer,
  Order,
  OrderItem,
  Payment,
  Product,
  ServiceRequest
} from "../../models/index.js";
import { getStorefrontSettings } from "../../models/system.js";
import { requireAuth, requireManager, requireStaff } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { uploadReceipt } from "../../middleware/upload.js";
import { RECEIPT_DIR } from "../../config/paths.js";
import { createOrder, findOrCreateCustomer } from "../../services/checkout.js";
import {
  addToCart,
  clearCart,
  getCart,
  removeFromCart,
  updateCart
} from "../../services/cart.js";
import { notifyUser, writeAudit } from "../../utils/audit.js";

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
const ALLOWED_TRANSITIONS = {
  pending: ["approved", "rejected", "cancelled"],
  approved: ["preparing", "cancelled"],
  preparing: ["ready"],
  ready: ["out_for_delivery", "completed"],
  out_for_delivery: ["completed"]
};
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
    view.payment = {
      ...view.payment,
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
  const lines = (await getCart(req)).map((line) => ({
    ...line,
    lineTotal: Number(line.product.price) * line.quantity
  }));
  const subtotal = lines.reduce((total, line) => total + line.lineTotal, 0);
  return { lines, subtotal, cartCount: lines.length };
}

async function linkCustomerIfNeeded(customer, userId) {
  if (userId && !customer.user_id) await customer.update({ user_id: userId });
  return customer;
}

async function discardReceipt(req) {
  if (!req.file?.path) return;
  try {
    await unlink(req.file.path);
  } catch {
    /* ignore cleanup errors */
  }
}

async function checkoutFail(req, res, message) {
  await discardReceipt(req);
  req.flash("error_msg", message);
  return res.redirect("/checkout");
}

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
    const where = { status: "active", availability: true };
    if (hiddenIds.size > 0) where.id = { [Op.notIn]: [...hiddenIds] };
    if (categoryId) where.category_id = categoryId;
    if (query) {
      where[Op.or] = [{ name: { [Op.substring]: query } }, { description: { [Op.substring]: query } }];
    }

    const [foundProducts, foundCategories] = await Promise.all([
      Product.findAll({
        where,
        include: [{ model: Category, as: "category", attributes: ["id", "name"], required: false }],
        order: [["name", "ASC"]]
      }),
      Category.findAll({ where: { status: "active" }, order: [["name", "ASC"]] })
    ]);

    const products = foundProducts
      .map((product) => {
        const plain = product.get({ plain: true });
        return { ...plain, isFeatured: featuredIds.has(product.id) };
      })
      .sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured) || a.name.localeCompare(b.name));
    const categories = foundCategories.map((category) => ({
      ...category.get({ plain: true }),
      isFeatured: featuredCategoryIds.has(category.id)
    }));

    res.render("storefront/menu", {
      title: "Menu | KitChain",
      storeSettings,
      products,
      categories,
      selectedCategory: categoryId,
      query,
      cartCount: Object.keys(req.session?.cart || {}).length
    });
  })
);

/* ------------------------------- Cart ---------------------------------- */

router.get(
  "/cart",
  asyncRoute(async (req, res) => {
    const view = await cartView(req);
    res.render("storefront/cart", { title: "Your cart | KitChain", ...view });
  })
);

router.post(
  "/cart/add",
  asyncRoute(async (req, res) => {
    try {
      await addToCart(req, req.body.productId, req.body.quantity ?? 1);
      req.flash("success_msg", "Added to your cart.");
      return res.redirect("/menu");
    } catch (error) {
      return fail(req, res, error, "/menu");
    }
  })
);

router.post(
  "/cart/update",
  asyncRoute(async (req, res) => {
    try {
      await updateCart(req, req.body.productId, req.body.quantity);
      req.flash("success_msg", "Cart updated.");
      return res.redirect("/cart");
    } catch (error) {
      return fail(req, res, error, "/cart");
    }
  })
);

router.post(
  "/cart/remove",
  asyncRoute(async (req, res) => {
    try {
      await removeFromCart(req, req.body.productId);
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
  asyncRoute(async (req, res) => {
    const view = await cartView(req);
    if (view.lines.length === 0) {
      req.flash("error_msg", "Your cart is empty.");
      return res.redirect("/cart");
    }
    const [customer, storeSettings] = await Promise.all([
      req.user?.id ? Customer.findOne({ where: { user_id: req.user.id } }) : Promise.resolve(null),
      getStorefrontSettings()
    ]);
    return res.render("storefront/checkout", {
      title: "Checkout | KitChain",
      ...view,
      customer,
      storeSettings
    });
  })
);

router.post(
  "/checkout",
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
    const email = clean(req.body.email, 255).toLowerCase();
    const orderType = clean(req.body.orderType, 20);
    const paymentMethod = clean(req.body.paymentMethod, 30);
    const termsAccepted = ["on", "1", "true"].includes(String(req.body.terms || "").toLowerCase());
    const deliveryAddress = clean(req.body.deliveryAddress, 500);
    const notes = clean(req.body.notes, 1000);
    const referenceCode = clean(req.body.referenceCode, 100);

    if (!termsAccepted) {
      return checkoutFail(req, res, "Please accept the terms before placing your order.");
    }
    if (!name || !phone) return checkoutFail(req, res, "Please enter your name and phone number.");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return checkoutFail(req, res, "Please enter a valid email address.");
    }
    if (!["pickup", "delivery"].includes(orderType)) {
      return checkoutFail(req, res, "Please choose pickup or delivery.");
    }
    if (!["cash", "gcash", "cash_on_delivery"].includes(paymentMethod)) {
      return checkoutFail(req, res, "Please choose a valid payment method.");
    }
    if (orderType === "delivery" && !deliveryAddress) {
      return checkoutFail(req, res, "Please enter a delivery address.");
    }
    if (paymentMethod === "gcash" && !req.file) {
      return checkoutFail(req, res, "Please upload your GCash payment receipt.");
    }
    if (referenceCode && (await Payment.findOne({ where: { reference_code: referenceCode } }))) {
      return checkoutFail(req, res, "That reference code is already in use. Please use a different one.");
    }

    try {
      const customer = await linkCustomerIfNeeded(
        await findOrCreateCustomer({
          name,
          phone,
          email: email || null,
          userId: req.user?.id || null
        }),
        req.user?.id || null
      );
      const { order } = await createOrder({
        items: view.lines.map((line) => ({ productId: line.productId, quantity: line.quantity })),
        customerId: customer.id,
        cashierId: null,
        channel: orderType === "delivery" ? "delivery" : "online",
        orderType,
        paymentMethod,
        taxRate: 0,
        discount: 0,
        notes: notes || null,
        deliveryAddress: orderType === "delivery" ? deliveryAddress : null,
        contactNumber: orderType === "delivery" ? phone : null,
        termsAccepted: true,
        initialStatus: "pending",
        performedBy: req.user?.id || null,
        req
      });

      if (req.file || referenceCode) {
        const payment = await Payment.findOne({ where: { order_id: order.id } });
        if (payment) {
          await payment.update({
            receipt_image: req.file ? req.file.filename : payment.receipt_image,
            reference_code: referenceCode || null
          });
        }
      }

      await clearCart(req);
      req.flash("success_msg", `Order ${order.order_number} was placed successfully.`);
      return res.redirect(`/orders/${order.id}`);
    } catch (error) {
      await discardReceipt(req);
      return fail(req, res, error, "/checkout");
    }
  })
);

/* ------------------------------- Orders -------------------------------- */

router.get(
  "/orders",
  requireAuth,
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
    return res.render("storefront/order", { title: `Order ${order.order_number} | KitChain`, order: view, isStaff });
  })
);

/* ---------------------------- Service requests -------------------------- */

router.get("/requests/new", (req, res) => {
  res.render("storefront/request-form", {
    title: "Request catering or delivery | KitChain",
    requestType: ["catering", "delivery"].includes(clean(req.query.type, 20)) ? clean(req.query.type, 20) : "catering",
    customer: null
  });
});

router.post(
  "/requests",
  asyncRoute(async (req, res) => {
    const requestType = clean(req.body.requestType, 20);
    const name = clean(req.body.customerName, 150);
    const phone = clean(req.body.contactNumber, 30);
    const email = clean(req.body.email, 255).toLowerCase();
    const details = clean(req.body.details, 2000);
    const guestCount = parseId(req.body.guestCount);

    if (!["catering", "delivery"].includes(requestType)) {
      req.flash("error_msg", "Please choose catering or delivery.");
      return res.redirect("/requests/new");
    }
    if (!name || !phone || !details) {
      req.flash("error_msg", "Please enter your name, phone number, and request details.");
      return res.redirect("/requests/new");
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      req.flash("error_msg", "Please enter a valid email address.");
      return res.redirect("/requests/new");
    }

    try {
      const customer = await linkCustomerIfNeeded(
        await findOrCreateCustomer({
          name,
          phone,
          email: email || null,
          userId: req.user?.id || null
        }),
        req.user?.id || null
      );
      const serviceRequest = await ServiceRequest.create({
        customer_id: customer.id,
        request_type: requestType,
        customer_name: name,
        contact_number: phone,
        email: email || null,
        event_date: requestType === "catering" && clean(req.body.eventDate, 10) ? clean(req.body.eventDate, 10) : null,
        event_time: requestType === "catering" && clean(req.body.eventTime, 5) ? clean(req.body.eventTime, 5) : null,
        event_location:
          requestType === "catering" ? clean(req.body.eventLocation, 500) || null : null,
        guest_count: requestType === "catering" ? guestCount : null,
        delivery_address:
          requestType === "delivery" ? clean(req.body.deliveryAddress, 500) || null : null,
        requested_date: requestType === "delivery" && clean(req.body.requestedDate, 10) ? clean(req.body.requestedDate, 10) : null,
        preferred_time: requestType === "delivery" && clean(req.body.preferredTime, 5) ? clean(req.body.preferredTime, 5) : null,
        details,
        special_instructions: clean(req.body.specialInstructions, 1000) || null,
        status: "pending"
      });
      await writeAudit({
        req,
        userId: req.user?.id || null,
        action: "SERVICE_REQUEST_CREATED",
        entityType: "ServiceRequest",
        entityId: serviceRequest.id,
        details: { request_type: requestType, customer_name: name }
      });
      req.flash("success_msg", "Your request has been submitted. We will contact you soon.");
      return res.redirect("/requests/new");
    } catch (error) {
      return fail(req, res, error, "/requests/new");
    }
  })
);

router.get(
  "/requests",
  requireAuth,
  asyncRoute(async (req, res) => {
    const customer = await Customer.findOne({ where: { user_id: req.user.id } });
    const requests = customer
      ? await ServiceRequest.findAll({ where: { customer_id: customer.id }, order: [["created_at", "DESC"]] })
      : [];
    res.render("storefront/requests", {
      title: "My requests | KitChain",
      requests: requests.map((request) => decorate(request))
    });
  })
);

/* ---------------------------- Admin: orders ----------------------------- */

router.get(
  "/admin/orders",
  requireStaff,
  asyncRoute(async (req, res) => {
    const status = clean(req.query.status, 40);
    const activeStatus = ORDER_STATUSES.includes(status) ? status : "";
    const orders = await Order.findAll({
      where: activeStatus ? { status: activeStatus } : {},
      include: [
        { model: Customer, as: "customer" },
        { model: Payment, as: "payment" }
      ],
      order: [["created_at", "DESC"]]
    });
    res.render("storefront/admin-orders", {
      title: "Order management | KitChain",
      orders: orders.map(decorateOrder),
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
    const order = id ? await Order.findByPk(id, { include: [{ model: Customer, as: "customer" }] }) : null;
    if (!order) {
      req.flash("error_msg", "That order does not exist.");
      return res.redirect("/admin/orders");
    }
    if (!ALLOWED_TRANSITIONS[order.status]?.includes(nextStatus)) {
      req.flash("error_msg", `Cannot change an order from ${order.status} to ${nextStatus || "that status"}.`);
      return res.redirect("/admin/orders");
    }

    try {
      const previousStatus = order.status;
      await order.update({ status: nextStatus, reviewed_by: req.user.id, reviewed_at: new Date() });
      await writeAudit({
        req,
        userId: req.user.id,
        action: "ORDER_STATUS_UPDATED",
        entityType: "Order",
        entityId: order.id,
        details: { from: previousStatus, to: nextStatus, order_number: order.order_number }
      });
      if (order.customer?.user_id) {
        await notifyUser(
          order.customer.user_id,
          "Order status updated",
          `Your order ${order.order_number} is now ${nextStatus.replaceAll("_", " ")}.`,
          `/orders/${order.id}`
        );
      }
      req.flash("success_msg", `Order ${order.order_number} is now ${nextStatus.replaceAll("_", " ")}.`);
      return res.redirect("/admin/orders");
    } catch (error) {
      return fail(req, res, error, "/admin/orders");
    }
  })
);

/* --------------------------- Admin: payments ---------------------------- */

router.get(
  "/admin/payments/:id/receipt",
  requireManager,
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
    const payment = id
      ? await Payment.findByPk(id, {
          include: [{ model: Order, as: "order", include: [{ model: Customer, as: "customer" }] }]
        })
      : null;
    if (!payment) {
      req.flash("error_msg", "That payment does not exist.");
      return res.redirect("/admin/orders");
    }

    const status = action === "verified" ? "verified" : "rejected";
    try {
      await payment.update({
        status,
        verified_by: req.user.id,
        verified_at: new Date(),
        remarks: clean(req.body.remarks, 1000) || null
      });
      await writeAudit({
        req,
        userId: req.user.id,
        action: action === "verified" ? "PAYMENT_VERIFIED" : "PAYMENT_REJECTED",
        entityType: "Payment",
        entityId: payment.id,
        details: { order_id: payment.order_id, status, remarks: payment.remarks }
      });
      const customer = payment.order?.customer;
      if (customer?.user_id) {
        await notifyUser(
          customer.user_id,
          status === "verified" ? "Payment verified" : "Payment rejected",
          `The payment for order ${payment.order?.order_number || payment.order_id} was ${status}.`,
          `/orders/${payment.order_id}`
        );
      }
      req.flash("success_msg", `Payment ${status}.`);
      return res.redirect("/admin/orders");
    } catch (error) {
      return fail(req, res, error, "/admin/orders");
    }
  });
}

router.post("/admin/payments/:id/verify", requireManager, reviewPayment("verified"));
router.post("/admin/payments/:id/reject", requireManager, reviewPayment("rejected"));

export default router;
