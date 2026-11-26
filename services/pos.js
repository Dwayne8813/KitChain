import { Op } from "sequelize";
import { sequelize, Order, OrderItem, Payment, Product, Supplier } from "../models/index.js";
import { applyStockMovement } from "./stock.js";
import { writeAudit } from "../utils/audit.js";

const REPORT_LIMIT = 10000;
const TOP_PRODUCT_LIMIT = 10;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Orders in these states have stock already deducted but are not final sales,
 * so they can be voided. Everything else is considered settled.
 */
const VOIDABLE_STATUSES = new Set(["completed", "approved", "ready"]);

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

function addDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function roundMoney(value) {
  return Number(Number(value).toFixed(2));
}

/**
 * Inclusive DATEONLY aggregate over a bounded order result set.
 * Void / rejected / cancelled orders are excluded from sales, but voids
 * are counted separately.
 */
export async function buildSalesReport({ startDate, endDate } = {}) {
  const start = normalizeDate(startDate, "start date");
  const end = normalizeDate(endDate, "end date");
  if (start > end) throw new Error("Start date must be on or before end date.");

  const orders = await Order.findAll({
    where: {
      created_at: {
        [Op.gte]: new Date(`${start}T00:00:00.000Z`),
        [Op.lt]: new Date(`${addDays(end, 1)}T00:00:00.000Z`)
      }
    },
    attributes: ["id", "order_number", "status", "total_amount", "created_at"],
    include: [{ model: OrderItem, as: "items", attributes: ["product_id", "product_name", "quantity", "subtotal"], required: false }],
    order: [
      ["created_at", "DESC"],
      ["id", "DESC"]
    ],
    limit: REPORT_LIMIT
  });

  let totalSales = 0;
  let orderCount = 0;
  let voidCount = 0;
  const dailyMap = new Map();
  const productMap = new Map();

  for (const order of orders) {
    const plain = order.get({ plain: true });
    const date = plain.created_at instanceof Date ? plain.created_at.toISOString().slice(0, 10) : String(plain.created_at || "").slice(0, 10);
    const bucket = dailyMap.get(date) || { date, orderCount: 0, voidCount: 0, totalSales: 0 };
    const amount = Number(plain.total_amount || 0);

    if (plain.status === "void") {
      voidCount += 1;
      bucket.voidCount += 1;
    } else if (plain.status !== "rejected" && plain.status !== "cancelled") {
      orderCount += 1;
      totalSales += amount;
      bucket.orderCount += 1;
      bucket.totalSales += amount;

      for (const item of plain.items || []) {
        const name = item.product_name || `Product #${item.product_id || "?"}`;
        const key = item.product_id ? `id:${item.product_id}` : `name:${name}`;
        const product = productMap.get(key) || { productId: item.product_id || null, name, quantity: 0, revenue: 0 };
        product.quantity += Number(item.quantity || 0);
        product.revenue += Number(item.subtotal || 0);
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
      totalSales: roundMoney(entry.totalSales),
      averageSale: entry.orderCount ? roundMoney(entry.totalSales / entry.orderCount) : 0
    }));

  const topProducts = [...productMap.values()]
    .sort((a, b) => b.revenue - a.revenue || b.quantity - a.quantity)
    .slice(0, TOP_PRODUCT_LIMIT)
    .map((product) => ({
      productId: product.productId,
      name: product.name,
      quantity: Math.round(product.quantity),
      revenue: roundMoney(product.revenue)
    }));

  return {
    totalSales: roundMoney(totalSales),
    orderCount,
    voidCount,
    averageSale: orderCount ? roundMoney(totalSales / orderCount) : 0,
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
    order.status = "void";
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

    const payment = await Payment.findOne({ where: { order_id: order.id }, transaction });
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
      details: { order_number: order.order_number, previous_status: previousStatus, item_count: items.length }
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
