import { Product } from "../models/index.js";

/**
 * Session cart helpers. The cart is stored as an object map keyed by the
 * string form of a product id: { "12": 2, "18": 1 }. Prices are never stored
 * in the session; they are always read from the product catalogue.
 */

function ensureCart(req) {
  if (!req.session) req.session = {};
  if (!req.session.cart || typeof req.session.cart !== "object" || Array.isArray(req.session.cart)) {
    req.session.cart = {};
  }
  return req.session.cart;
}

function productKey(productId) {
  const id = Number(productId);
  if (!Number.isInteger(id) || id <= 0) throw new Error("That item is not available.");
  return String(id);
}

function quantityValue(quantity) {
  const value = Number(quantity);
  if (!Number.isInteger(value) || value < 1 || value > 99) {
    throw new Error("Quantity must be between 1 and 99.");
  }
  return value;
}

async function availableProduct(key) {
  const product = await Product.findOne({
    where: { id: Number(key), status: "active", availability: true }
  });
  if (!product) throw new Error("That item is no longer available. Please refresh the menu.");
  return product;
}

export async function getCart(req) {
  const cart = ensureCart(req);
  const keys = Object.keys(cart).filter((key) => {
    const id = Number(key);
    return Number.isInteger(id) && id > 0 && Number(cart[key]) > 0;
  });
  if (keys.length === 0) return [];

  const products = await Product.findAll({
    where: { id: keys.map(Number), status: "active", availability: true }
  });
  const byId = new Map(products.map((product) => [String(product.id), product.get({ plain: true })]));

  return keys
    .filter((key) => byId.has(key))
    .map((key) => ({ productId: Number(key), quantity: Number(cart[key]), product: byId.get(key) }));
}

export async function addToCart(req, productId, quantity = 1) {
  const key = productKey(productId);
  const amount = quantityValue(quantity);
  await availableProduct(key);

  const cart = ensureCart(req);
  const next = Number(cart[key] || 0) + amount;
  if (next > 99) throw new Error("You can order at most 99 of one item.");
  cart[key] = next;
  return getCart(req);
}

export async function updateCart(req, productId, quantity) {
  const key = productKey(productId);
  const amount = quantityValue(quantity);
  await availableProduct(key);

  const cart = ensureCart(req);
  cart[key] = amount;
  return getCart(req);
}

export async function removeFromCart(req, productId) {
  const key = productKey(productId);
  const cart = ensureCart(req);
  delete cart[key];
  return getCart(req);
}

export async function clearCart(req) {
  if (!req.session) req.session = {};
  req.session.cart = {};
  return [];
}
