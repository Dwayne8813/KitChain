import { Product } from "../models/index.js";
import { applyStockMovement } from "./stock.js";

function userFacing(message) {
  const error = new Error(message);
  error.userFacing = true;
  return error;
}

/**
 * Return a coarse stock status. Expiry takes priority over quantity because an
 * expired item should be reviewed even if the ledger still shows units on hand.
 */
export function stockStatus(product) {
  if (!product) return "out";

  const expiry = product.expiry_date ? String(product.expiry_date).slice(0, 10) : null;
  const today = new Date().toISOString().slice(0, 10);
  if (expiry && expiry < today) return "expired";

  const stock = Number(product.stock ?? 0);
  const reorder = Number(product.reorder_level ?? 0);
  if (!Number.isFinite(stock) || stock <= 0) return "out";
  if (Number.isFinite(reorder) && stock <= reorder) return "low";
  return "ok";
}

/**
 * Build the dashboard summary from a list of products (models or plain objects).
 * Money is accumulated in whole centavos so totals stay as exact decimal strings.
 */
export function inventoryMetrics(products = []) {
  const items = Array.isArray(products) ? products : [];
  let totalValueCents = 0;
  let lowCount = 0;
  let outCount = 0;
  let expiredCount = 0;
  const lowStock = [];

  for (const raw of items) {
    const product = raw && typeof raw.get === "function" ? raw.get({ plain: true }) : raw;
    if (!product) continue;

    const status = stockStatus(product);
    const quantity = Number(product.stock ?? 0);
    const unitCost = Number(product.cost ?? product.price ?? 0);
    const safeQuantity = Number.isFinite(quantity) ? quantity : 0;
    const safeCost = Number.isFinite(unitCost) ? unitCost : 0;
    totalValueCents += Math.round(safeQuantity * safeCost * 100);

    if (status === "low") lowCount += 1;
    if (status === "out") outCount += 1;
    if (status === "expired") expiredCount += 1;
    if (status !== "ok") lowStock.push({ ...product, status });
  }

  return {
    totalValue: (totalValueCents / 100).toFixed(2),
    trackedProducts: items.length,
    inStockCount: items.length - lowCount - outCount - expiredCount,
    lowCount,
    outCount,
    lowOutCount: lowCount + outCount,
    expiredCount,
    lowStock
  };
}

/**
 * Record spoilage as a negative stock movement. There is no WasteLog table, so
 * the reason and computed loss are persisted in StockMovement.note; the caller
 * writes the matching WASTE_LOGGED audit entry with the same loss value.
 */
export async function logWaste({ productId, quantity, reason = null, performedBy = null, transaction }) {
  if (!transaction) throw userFacing("A database transaction is required to log waste.");

  const id = Number(productId);
  if (!Number.isInteger(id) || id <= 0) throw userFacing("Select a valid product.");

  const submitted = Number(quantity);
  if (!Number.isInteger(submitted) || submitted <= 0) {
    throw userFacing("Waste quantity must be a whole number greater than zero.");
  }
  const quantityFixed = String(submitted);
  const wasteQuantity = submitted;

  const product = await Product.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!product) throw userFacing("That product could not be found.");

  const currentStock = Number(product.stock ?? 0);
  if (!Number.isFinite(currentStock) || wasteQuantity > currentStock) {
    throw userFacing(`You cannot waste more than the current stock of ${product.name}.`);
  }

  // Cost is the valuation basis; fall back to price when cost is unset/zero.
  const cost = Number(product.cost) || Number(product.price) || 0;
  const unitCost = (Number.isFinite(cost) && cost > 0 ? cost : 0).toFixed(2);
  const lossValue = (Math.round(wasteQuantity * Number(unitCost) * 100) / 100).toFixed(2);
  const cleanReason = typeof reason === "string" ? reason.trim() || null : null;
  const note = `Waste${cleanReason ? ` (${cleanReason})` : ""}: ${quantityFixed} ${product.unit || "unit"} | Loss value ₱${lossValue}`;

  const movement = await applyStockMovement({
    productId: id,
    movementType: "waste",
    quantity: -wasteQuantity,
    unitCost,
    referenceType: "Waste",
    referenceId: null,
    performedBy: performedBy ?? null,
    note,
    transaction
  });

  return {
    movementId: movement.id,
    productId: product.id,
    productName: product.name,
    sku: product.sku,
    quantity: quantityFixed,
    unitCost,
    lossValue,
    reason: cleanReason,
    note,
    performedBy: performedBy ?? null,
    createdAt: movement.created_at
  };
}
