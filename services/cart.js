import { Op, UniqueConstraintError } from "sequelize";
import { Cart, CartItem, Category, Product, sequelize } from "../models/index.js";

function productKey(productId) {
  const id = Number(productId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("That item is not available.");
  return id;
}

function quantityValue(quantity) {
  const value = Number(quantity);
  if (!Number.isSafeInteger(value) || value < 1 || value > 99) {
    throw new Error("Quantity must be between 1 and 99.");
  }
  return value;
}

async function activeCart(userId, transaction) {
  let cart = await Cart.findOne({ where: { user_id: userId, status: "active" }, transaction, lock: transaction?.LOCK.UPDATE });
  if (cart) return cart;

  try {
    cart = await Cart.create({ user_id: userId, active_user_id: userId }, { transaction });
    return cart;
  } catch (error) {
    if (!(error instanceof UniqueConstraintError)) throw error;
    return Cart.findOne({ where: { user_id: userId, status: "active" }, transaction, lock: transaction?.LOCK.UPDATE });
  }
}

async function availableProduct(productId) {
  const product = await Product.findOne({
    where: { id: productId, status: "active", availability: true, is_archived: false, stock: { [Op.gt]: 0 } },
    include: [{ model: Category, as: "category", where: { status: "active", is_archived: false }, required: true }]
  });
  if (!product) throw new Error("That item is no longer available. Please refresh the menu.");
  return product;
}

export async function getCart(userId) {
  const cart = await Cart.findOne({
    where: { user_id: userId, status: "active" },
    include: [{
      model: CartItem,
      as: "items",
      include: [{ model: Product, as: "product", include: [{ model: Category, as: "category", required: false }] }]
    }],
    order: [[{ model: CartItem, as: "items" }, "id", "ASC"]]
  });
  if (!cart) return [];
  return cart.items.map((item) => {
    const product = item.product?.get({ plain: true }) || null;
    const available = Boolean(
      product &&
      product.status === "active" &&
      product.availability &&
      !product.is_archived &&
      Number(product.stock) > 0 &&
      product.category?.status === "active" &&
      !product.category?.is_archived
    );
    return {
      productId: item.product_id,
      quantity: item.quantity,
      product,
      available
    };
  });
}

export async function addToCart(userId, rawProductId, rawQuantity = 1) {
  const productId = productKey(rawProductId);
  const amount = quantityValue(rawQuantity);
  await availableProduct(productId);
  await sequelize.transaction(async (transaction) => {
    const cart = await activeCart(userId, transaction);
    const item = await CartItem.findOne({
      where: { cart_id: cart.id, product_id: productId },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!item) {
      await CartItem.create({ cart_id: cart.id, product_id: productId, quantity: amount }, { transaction });
      return;
    }
    const next = item.quantity + amount;
    if (next > 99) throw new Error("You can order at most 99 of one item.");
    await item.update({ quantity: next }, { transaction });
  });
  return getCart(userId);
}

export async function updateCart(userId, rawProductId, rawQuantity) {
  const productId = productKey(rawProductId);
  const amount = quantityValue(rawQuantity);
  await availableProduct(productId);
  await sequelize.transaction(async (transaction) => {
    const cart = await activeCart(userId, transaction);
    const item = await CartItem.findOne({
      where: { cart_id: cart.id, product_id: productId },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!item) throw new Error("That item is no longer in your cart.");
    await item.update({ quantity: amount }, { transaction });
  });
  return getCart(userId);
}

export async function removeFromCart(userId, rawProductId) {
  const productId = productKey(rawProductId);
  await sequelize.transaction(async (transaction) => {
    const cart = await Cart.findOne({
      where: { user_id: userId, status: "active" },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (cart) await CartItem.destroy({ where: { cart_id: cart.id, product_id: productId }, transaction });
  });
  return getCart(userId);
}

export async function clearCart(userId) {
  await sequelize.transaction(async (transaction) => {
    const cart = await Cart.findOne({
      where: { user_id: userId, status: "active" },
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (cart) await CartItem.destroy({ where: { cart_id: cart.id }, transaction });
  });
  return [];
}
