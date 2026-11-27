import { Product, StockMovement } from "../models/index.js";

function toMilli(value) {
  const raw = String(value ?? "0").trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,3}))?$/.exec(raw);
  if (!match) throw new Error("Stock quantity must have at most three decimal places.");
  const magnitude = BigInt(match[2]) * 1000n + BigInt((match[3] || "").padEnd(3, "0") || "0");
  return match[1] ? -magnitude : magnitude;
}

function milliToQuantity(value) {
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  return `${negative ? "-" : ""}${magnitude / 1000n}.${String(magnitude % 1000n).padStart(3, "0")}`;
}

/**
 * Apply a signed quantity delta to a product and record it in the stock ledger.
 * Callers must pass a transaction so stock and ledger stay atomic.
 */
export async function applyStockMovement({
  productId,
  movementType,
  quantity,
  unitCost = null,
  referenceType = null,
  referenceId = null,
  performedBy = null,
  note = null,
  transaction
}) {
  const deltaMilli = toMilli(quantity);
  if (deltaMilli === 0n) throw new Error("Stock quantity must not be zero.");

  const product = await Product.findByPk(productId, {
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (!product) throw new Error("Product not found.");

  const currentMilli = toMilli(product.stock);
  const nextMilli = currentMilli + deltaMilli;
  if (nextMilli < 0n) {
    throw new Error(`Insufficient stock for ${product.name}.`);
  }

  product.stock = milliToQuantity(nextMilli);
  if (nextMilli <= 0n) product.availability = false;
  else if (deltaMilli > 0n && currentMilli <= 0n && product.status === "active") {
    product.availability = true;
  }
  await product.save({ transaction });

  return StockMovement.create(
    {
      product_id: product.id,
      movement_type: movementType,
      quantity: milliToQuantity(deltaMilli),
      unit_cost: unitCost === null ? null : Number(unitCost).toFixed(2),
      reference_type: referenceType,
      reference_id: referenceId,
      performed_by: performedBy,
      note
    },
    { transaction }
  );
}
