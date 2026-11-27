import { randomBytes } from "node:crypto";
import { sequelize, Product, PurchaseOrder, PurchaseOrderItem, Supplier } from "../models/index.js";
import { applyStockMovement } from "./stock.js";
import { writeAudit } from "../utils/audit.js";

function toCents(value, label) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? "").trim());
  if (!match) throw new Error(`${label} must be a non-negative amount with at most two decimal places.`);
  return BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0") || "0");
}

function toMilli(value, label) {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(String(value ?? "").trim());
  if (!match) throw new Error(`${label} must be a positive quantity with at most three decimal places.`);
  const quantity = BigInt(match[1]) * 1000n + BigInt((match[2] || "").padEnd(3, "0") || "0");
  if (quantity <= 0n) throw new Error(`${label} must be greater than zero.`);
  return quantity;
}

function centsToMoney(value) {
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function milliToQuantity(value) {
  return `${value / 1000n}.${String(value % 1000n).padStart(3, "0")}`;
}

export function calculatePurchaseLineTotal(quantity, unitCost) {
  const amount = (toMilli(quantity, "Quantity") * toCents(unitCost, "Unit cost") + 500n) / 1000n;
  return centsToMoney(amount);
}

function normalizeLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) throw new Error("Add at least one product to the purchase order.");
  const byProduct = new Map();
  for (const line of lines) {
    const productId = Number(line.productId ?? line.product_id);
    if (!Number.isSafeInteger(productId) || productId <= 0) throw new Error("Select a valid product.");
    const quantity = toMilli(line.quantity, "Quantity");
    const unitCost = toCents(line.unitCost ?? line.unit_cost, "Unit cost");
    const existing = byProduct.get(productId);
    if (existing && existing.unitCost !== unitCost) {
      throw new Error("A product cannot have multiple unit costs in one purchase order.");
    }
    byProduct.set(productId, {
      productId,
      quantity: (existing?.quantity || 0n) + quantity,
      unitCost
    });
  }
  return [...byProduct.values()].sort((left, right) => left.productId - right.productId);
}

export async function createPurchaseOrder({ supplierId, lines, createdBy, req } = {}) {
  const id = Number(supplierId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Select a valid supplier.");
  const normalizedLines = normalizeLines(lines);

  return sequelize.transaction(async (transaction) => {
    const supplier = await Supplier.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!supplier || supplier.status !== "active" || supplier.is_archived) throw new Error("Supplier not found or unavailable.");

    let totalCents = 0n;
    for (const line of normalizedLines) {
      const product = await Product.findByPk(line.productId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!product || product.status !== "active" || product.is_archived) {
        throw new Error(`Product ${line.productId} is not available for purchase.`);
      }
      totalCents += (line.quantity * line.unitCost + 500n) / 1000n;
    }

    const order = await PurchaseOrder.create(
      {
        reference_number: `PO-${Date.now()}-${randomBytes(5).toString("hex")}`,
        supplier_id: supplier.id,
        total_amount: centsToMoney(totalCents),
        created_by: createdBy
      },
      { transaction }
    );

    for (const line of normalizedLines) {
      await PurchaseOrderItem.create(
        {
          purchase_order_id: order.id,
          product_id: line.productId,
          quantity: milliToQuantity(line.quantity),
          unit_cost: centsToMoney(line.unitCost),
          line_total: calculatePurchaseLineTotal(milliToQuantity(line.quantity), centsToMoney(line.unitCost))
        },
        { transaction }
      );
    }

    await writeAudit({
      req,
      userId: createdBy,
      action: "PURCHASE_ORDER_CREATED",
      entityType: "PurchaseOrder",
      entityId: order.id,
      details: { reference_number: order.reference_number, total: order.total_amount },
      transaction
    });

    return order;
  });
}

export async function receivePurchaseOrder({ purchaseOrderId, receivedBy, req } = {}) {
  const id = Number(purchaseOrderId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid purchase order.");

  return sequelize.transaction(async (transaction) => {
    const order = await PurchaseOrder.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!order) throw new Error("Purchase order not found.");
    if (order.status !== "pending") throw new Error("Only pending purchase orders can be received.");

    const lines = await PurchaseOrderItem.findAll({
      where: { purchase_order_id: order.id },
      order: [["product_id", "ASC"]],
      transaction
    });
    if (lines.length === 0) throw new Error("This purchase order has no items.");

    for (const line of lines) {
      const product = await Product.findByPk(line.product_id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!product || product.status !== "active" || product.is_archived) {
        throw new Error(`Product ${line.product_id} is no longer available.`);
      }
      await applyStockMovement({
        productId: product.id,
        movementType: "purchase",
        quantity: line.quantity,
        unitCost: line.unit_cost,
        referenceType: "PurchaseOrder",
        referenceId: order.id,
        performedBy: receivedBy,
        note: `Received ${order.reference_number}`,
        transaction
      });
      product.cost = line.unit_cost;
      await product.save({ transaction });
    }

    order.status = "received";
    order.received_by = receivedBy;
    order.received_at = new Date();
    await order.save({ transaction });

    await writeAudit({
      req,
      userId: receivedBy,
      action: "PURCHASE_ORDER_RECEIVED",
      entityType: "PurchaseOrder",
      entityId: order.id,
      details: { reference_number: order.reference_number, line_count: lines.length },
      transaction
    });
    return order;
  });
}

export async function cancelPurchaseOrder({ purchaseOrderId, cancelledBy, req } = {}) {
  const id = Number(purchaseOrderId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid purchase order.");

  return sequelize.transaction(async (transaction) => {
    const order = await PurchaseOrder.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!order) throw new Error("Purchase order not found.");
    if (order.status !== "pending") throw new Error("Only pending purchase orders can be cancelled.");

    order.status = "cancelled";
    await order.save({ transaction });
    await writeAudit({
      req,
      userId: cancelledBy,
      action: "PURCHASE_ORDER_CANCELLED",
      entityType: "PurchaseOrder",
      entityId: order.id,
      details: { reference_number: order.reference_number },
      transaction
    });
    return order;
  });
}
