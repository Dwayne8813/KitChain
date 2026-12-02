import { Op } from "sequelize";
import { sequelize, Order, OrderItem, Payment, Product, Supplier } from "../models/index.js";
import { applyStockMovement } from "./stock.js";
import { writeAudit } from "../utils/audit.js";
import { localDate, localMidnightUtc, addLocalDays } from "../utils/timezone.js";

const REPORT_LIMIT = 10000;
const TOP_PRODUCT_LIMIT = 10;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Orders in these states have stock already deducted but are not final sales,
 * so they can be voided. Everything else is considered settled.
 */
const VOIDABLE_STATUSES = new Set(["completed", "approved", "ready"]);

/** True when an order has stock deducted but is still a cancellable sale. */
export function canVoidOrder(status) {
  return VOIDABLE_STATUSES.has(status);
}

function isBlank(value) {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

/**
 * Accepts either a JSON array in body.items or parallel form arrays
 * (productId[] / quantity[]). Blank rows are ignored; malformed rows throw.
 */
export function parsePosItems(body = {}) {
  const source = body && typeof body === "object" ? body : {};
  let rawItems;

  if (!isBlank(source.items)) {
    rawItems = source.items;
    if (typeof rawItems === "string") {
      try {
        rawItems = JSON.parse(rawItems);
      } catch {
        throw new Error("Invalid items payload.");
      }
    }
    if (!Array.isArray(rawItems)) throw new Error("Invalid items payload.");
  } else {
    const productIds = asArray(source.productId ?? source["productId[]"]);
    const quantities = asArray(source.quantity ?? source["quantity[]"]);
    const length = Math.max(productIds.length, quantities.length);
    rawItems = Array.from({ length }, (_, index) => ({
      productId: productIds[index],
      quantity: quantities[index]
    }));
  }

  const items = [];
  for (const raw of rawItems) {
    let rawProductId;
    let rawQuantity;

    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      rawProductId = raw.productId ?? raw.product_id ?? raw.id;
      rawQuantity = raw.quantity;
    } else if (Array.isArray(raw)) {
      [rawProductId, rawQuantity] = raw;
    } else {
      throw new Error("Invalid order item.");
    }

    const productBlank = isBlank(rawProductId);
    const quantityBlank = isBlank(rawQuantity);
    if (productBlank && quantityBlank) continue;
    if (productBlank || quantityBlank) throw new Error("Each cart item needs a product and a quantity.");

    const productId = Number(rawProductId);
    const quantity = Number(rawQuantity);
    if (!Number.isInteger(productId) || productId <= 0) throw new Error("Invalid product selected.");
    if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("Quantity must be a whole number.");

    items.push({ productId, quantity });
  }

  return items;
}

function normalizeDate(value, label) {
  const date = String(value ?? "").trim();
  if (!DATE_PATTERN.test(date)) throw new Error(`Invalid ${label}.`);
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`Invalid ${label}.`);
  }
  return date;
}

function decimalToUnits(value, scale, label) {
  const raw = String(value ?? "0").trim();
  const match = new RegExp(`^(\\d+)(?:\\.(\\d{1,${scale}}))?$`).exec(raw);
  if (!match) throw new Error(`Invalid stored ${label}.`);
  return BigInt(match[1]) * (10n ** BigInt(scale)) + BigInt((match[2] || "").padEnd(scale, "0") || "0");
}

function centsToMoney(cents) {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

function roundDivision(value, divisor) {
  return (value + divisor / 2n) / divisor;
}

function milliToQuantity(milli) {
  return `${milli / 1000n}.${String(milli % 1000n).padStart(3, "0")}`.replace(/\.?0+$/, "");
}

/**
 * Inclusive DATEONLY aggregate over a bounded order result set.
 * Void / rejected / cancelled orders are excluded from sales, but voids
 * are counted separately.
 */
export async function buildSalesReport({ startDate, endDate, paymentMethod = "", cashierId = null, status = "all" } = {}) {
  const start = normalizeDate(startDate, "start date");
  const end = normalizeDate(endDate, "end date");
  if (start > end) throw new Error("Start date must be on or before end date.");

  const where = {
    created_at: {
      [Op.gte]: localMidnightUtc(start),
      [Op.lt]: localMidnightUtc(addLocalDays(end, 1))
    }
  };
  if (cashierId) where.cashier_id = cashierId;
  if (status === "void") where.status = "void";
  else if (status === "active") where.status = { [Op.notIn]: ["void", "rejected", "cancelled"] };

  const orders = await Order.findAll({
    where,
    attributes: ["id", "order_number", "status", "total_amount", "created_at"],
    include: [
      { model: OrderItem, as: "items", attributes: ["product_id", "product_name", "quantity", "subtotal"], required: false },
      {
        model: Payment,
        as: "payment",
        attributes: ["method"],
        required: Boolean(paymentMethod),
        ...(paymentMethod ? { where: { method: paymentMethod } } : {})
      }
    ],
    order: [
      ["created_at", "DESC"],
      ["id", "DESC"]
    ],
    limit: REPORT_LIMIT
  });

  let totalSales = 0n;
  let orderCount = 0;
  let voidCount = 0;
  const dailyMap = new Map();
  const productMap = new Map();

  for (const order of orders) {
    const plain = order.get({ plain: true });
    const date = localDate(new Date(plain.created_at));
    const bucket = dailyMap.get(date) || { date, orderCount: 0, voidCount: 0, totalCents: 0n };
    const amount = decimalToUnits(plain.total_amount, 2, "order total");

    if (plain.status === "void") {
      voidCount += 1;
      bucket.voidCount += 1;
    } else if (plain.status !== "rejected" && plain.status !== "cancelled") {
      orderCount += 1;
      totalSales += amount;
      bucket.orderCount += 1;
      bucket.totalCents += amount;

      for (const item of plain.items || []) {
        const name = item.product_name || `Product #${item.product_id || "?"}`;
        const key = item.product_id ? `id:${item.product_id}` : `name:${name}`;
        const product = productMap.get(key) || { productId: item.product_id || null, name, quantityMilli: 0n, revenueCents: 0n };
        product.quantityMilli += decimalToUnits(item.quantity, 3, "item quantity");
        product.revenueCents += decimalToUnits(item.subtotal, 2, "item subtotal");
        productMap.set(key, product);
      }
    }

    dailyMap.set(date, bucket);
  }

  const daily = [...dailyMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => ({
      date: entry.date,
      orderCount: entry.orderCount,
      voidCount: entry.voidCount,
      totalSales: centsToMoney(entry.totalCents),
      averageSale: entry.orderCount ? centsToMoney(roundDivision(entry.totalCents, BigInt(entry.orderCount))) : "0.00"
    }));

  const topProducts = [...productMap.values()]
    .sort((a, b) => (a.revenueCents === b.revenueCents ? 0 : a.revenueCents > b.revenueCents ? -1 : 1)
      || (a.quantityMilli === b.quantityMilli ? 0 : a.quantityMilli > b.quantityMilli ? -1 : 1))
    .slice(0, TOP_PRODUCT_LIMIT)
    .map((product) => ({
      productId: product.productId,
      name: product.name,
      quantity: milliToQuantity(product.quantityMilli),
      revenue: centsToMoney(product.revenueCents)
    }));

  return {
    totalSales: centsToMoney(totalSales),
    orderCount,
    voidCount,
    averageSale: orderCount ? centsToMoney(roundDivision(totalSales, BigInt(orderCount))) : "0.00",
    daily,
    topProducts
  };
}

/**
 * Voids an order and reverses its stock movements atomically.
 * Only completed / approved / ready orders may be voided.
 */
export async function voidOrder({ orderId, performedBy = null, req = null } = {}) {
  const id = Number(orderId);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid order.");

  return sequelize.transaction(async (transaction) => {
    const order = await Order.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!order) throw new Error("Order not found.");
    if (!VOIDABLE_STATUSES.has(order.status)) {
      throw new Error(order.status === "void" ? "Order is already voided." : "Only completed, approved, or ready orders can be voided.");
    }

    const previousStatus = order.status;
    const payment = await Payment.findOne({ where: { order_id: order.id }, transaction });
    order.status_before_void = previousStatus;
    order.payment_status_before_void = payment?.status || null;
    order.status = "void";
    order.voided_by = performedBy;
    order.voided_at = new Date();
    await order.save({ transaction });

    const items = await OrderItem.findAll({ where: { order_id: order.id }, transaction });
    for (const item of items) {
      if (item.product_id === null || item.product_id === undefined) continue;
      await applyStockMovement({
        productId: item.product_id,
        movementType: "void",
        quantity: Number(item.quantity),
        referenceType: "OrderVoid",
        referenceId: order.id,
        performedBy,
        note: `Void of order ${order.order_number}`,
        transaction
      });
    }

    if (payment) {
      payment.status = "rejected";
      payment.remarks = `Order ${order.order_number} was voided.`;
      await payment.save({ transaction });
    }

    await writeAudit({
      req,
      userId: performedBy,
      action: "ORDER_VOIDED",
      entityType: "Order",
      entityId: order.id,
      details: { order_number: order.order_number, previous_status: previousStatus, item_count: items.length },
      transaction
    });

    return order;
  });
}

export async function restoreOrder({ orderId, performedBy = null, req = null } = {}) {
  const id = Number(orderId);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid order.");

  return sequelize.transaction(async (transaction) => {
    const order = await Order.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!order) throw new Error("Order not found.");
    if (order.status !== "void") throw new Error("Only voided orders can be restored.");

    const items = await OrderItem.findAll({
      where: { order_id: order.id },
      order: [["product_id", "ASC"]],
      transaction
    });
    for (const item of items) {
      if (item.product_id === null || item.product_id === undefined) continue;
      await applyStockMovement({
        productId: item.product_id,
        movementType: "sale",
        quantity: -Number(item.quantity),
        referenceType: "OrderRestore",
        referenceId: order.id,
        performedBy,
        note: `Restore of order ${order.order_number}`,
        transaction
      });
    }

    const payment = await Payment.findOne({ where: { order_id: order.id }, transaction });
    if (payment) {
      payment.status = order.payment_status_before_void || (payment.method === "gcash" ? "pending" : "verified");
      payment.remarks = null;
      await payment.save({ transaction });
    }

    order.status = order.status_before_void || "completed";
    order.status_before_void = null;
    order.payment_status_before_void = null;
    order.restored_by = performedBy;
    order.restored_at = new Date();
    await order.save({ transaction });

    await writeAudit({
      req,
      userId: performedBy,
      action: "ORDER_RESTORED",
      entityType: "Order",
      entityId: order.id,
      details: { order_number: order.order_number, item_count: items.length },
      transaction
    });

    return order;
  });
}

/**
 * Records a purchase receipt, adds stock through the shared ledger, and
 * refreshes the product cost when a unit cost is supplied.
 */
export async function receiveStock({
  productId,
  quantity,
  unitCost = null,
  supplierId = null,
  invoiceNumber = null,
  performedBy = null,
  req = null
} = {}) {
  const id = Number(productId);
  const delta = Number(quantity);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Select a valid product.");
  if (!Number.isInteger(delta) || delta <= 0) throw new Error("Quantity must be a whole number greater than zero.");

  const hasCost = !isBlank(unitCost);
  const cost = hasCost ? Number(unitCost) : null;
  if (hasCost && (!Number.isFinite(cost) || cost < 0)) throw new Error("Invalid unit cost.");

  const hasSupplier = !isBlank(supplierId);
  const supplierKey = hasSupplier ? Number(supplierId) : null;
  if (hasSupplier && (!Number.isInteger(supplierKey) || supplierKey <= 0)) throw new Error("Select a valid supplier.");

  const invoice = String(invoiceNumber ?? "").trim().slice(0, 100) || null;

  return sequelize.transaction(async (transaction) => {
    let supplierName = null;
    if (hasSupplier) {
      const supplier = await Supplier.findByPk(supplierKey, { transaction });
      if (!supplier) throw new Error("Supplier not found.");
      supplierName = supplier.name;
    }

    const noteParts = [`Stock received${supplierName ? ` from ${supplierName}` : ""}`];
    if (invoice) noteParts.push(`Invoice: ${invoice}`);

    const movement = await applyStockMovement({
      productId: id,
      movementType: "purchase",
      quantity: delta,
      unitCost: cost,
      referenceType: "PurchaseOrder",
      referenceId: null,
      performedBy,
      note: noteParts.join(" | "),
      transaction
    });

    if (cost !== null) {
      const product = await Product.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (product) {
        product.cost = cost.toFixed(2);
        await product.save({ transaction });
      }
    }

    await writeAudit({
      req,
      userId: performedBy,
      action: "PURCHASE_RECEIVED",
      entityType: "Product",
      entityId: id,
      details: {
        product_id: id,
        quantity: String(delta),
        unit_cost: cost === null ? null : cost.toFixed(2),
        supplier_id: supplierKey,
        invoice_number: invoice
      }
    });

    return movement;
  });
}
