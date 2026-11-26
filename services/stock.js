import { Product, StockMovement } from "../models/index.js";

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
  const delta = Number(quantity);
  if (!Number.isInteger(delta) || delta === 0) {
    throw new Error("Stock quantity must be a whole number.");
  }

  const product = await Product.findByPk(productId, {
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (!product) throw new Error("Product not found.");

  const nextStock = Number(product.stock) + delta;
  if (nextStock < 0) {
    throw new Error(`Insufficient stock for ${product.name}.`);
  }

  product.stock = String(Math.round(nextStock));
  await product.save({ transaction });

  return StockMovement.create(
    {
      product_id: product.id,
      movement_type: movementType,
      quantity: String(delta),
      unit_cost: unitCost === null ? null : Number(unitCost).toFixed(2),
      reference_type: referenceType,
      reference_id: referenceId,
      performed_by: performedBy,
      note
    },
    { transaction }
  );
}
