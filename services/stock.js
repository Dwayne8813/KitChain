import { Product, StockMovement } from "../models/index.js";

function toUnits(value) {
  const raw = String(value ?? "0").trim();
  // Stored DECIMAL values can end in ".000"; only a zero fractional part is a whole number.
  const match = /^(-?)(\d+)(?:\.0+)?$/.exec(raw);
  if (!match) throw new Error("Quantity must be a whole number.");
  return BigInt(`${match[1]}${match[2]}`);
}

function unitsToQuantity(value) {
  return String(value);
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
  const deltaUnits = toUnits(quantity);
  if (deltaUnits === 0n) throw new Error("Quantity must not be zero.");

  const product = await Product.findByPk(productId, {
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (!product) throw new Error("Product not found.");

  const currentUnits = toUnits(product.stock);
  const nextUnits = currentUnits + deltaUnits;
  if (nextUnits < 0n) {
    throw new Error(`Insufficient stock for ${product.name}.`);
  }

  product.stock = unitsToQuantity(nextUnits);
  if (nextUnits <= 0n) product.availability = false;
  else if (deltaUnits > 0n && currentUnits <= 0n && product.status === "active") {
    product.availability = true;
  }
  await product.save({ transaction });

  return StockMovement.create(
    {
      product_id: product.id,
      movement_type: movementType,
      quantity: unitsToQuantity(deltaUnits),
      unit_cost: unitCost === null ? null : Number(unitCost).toFixed(2),
      reference_type: referenceType,
      reference_id: referenceId,
      performed_by: performedBy,
      note
    },
    { transaction }
  );
}
