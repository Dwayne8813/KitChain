import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import { randomBytes } from "node:crypto";
import { Op } from "sequelize";
import { sequelize, Category, Product, StockMovement, User } from "../../models/index.js";
import { requireAdmin, requireManager } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { uploadProductImage } from "../../middleware/upload.js";
import { UPLOAD_DIR } from "../../config/paths.js";
import { writeAudit } from "../../utils/audit.js";
import { applyStockMovement } from "../../services/stock.js";
import { logWaste, stockStatus, inventoryMetrics } from "../../services/waste.js";

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "Inventory management";
  next();
});

const UPLOAD_PREFIX = "/uploads/";
const MOVEMENT_TYPES = ["purchase", "sale", "adjustment", "waste", "void", "return"];
const SORT_COLUMNS = {
  sku: "sku",
  name: "name",
  stock: "stock",
  reorder_level: "reorder_level",
  price: "price",
  cost: "cost",
  expiry_date: "expiry_date",
  created_at: "created_at"
};
const STATUS_PRIORITY = { expired: 4, out: 3, low: 2, high: 1, ok: 0 };
const STATUS_META = {
  expired: { label: "Expired", className: "bg-rose-100 text-rose-700 ring-rose-200" },
  out: { label: "Out of stock", className: "bg-red-100 text-red-700 ring-red-200" },
  low: { label: "Low stock", className: "bg-amber-100 text-amber-700 ring-amber-200" },
  high: { label: "High stock", className: "bg-sky-100 text-sky-700 ring-sky-200" },
  ok: { label: "In stock", className: "bg-emerald-100 text-emerald-700 ring-emerald-200" }
};

function canManage(req) {
  return ["admin", "manager"].includes(req.user?.role);
}

function toPlain(record) {
  return record && typeof record.get === "function" ? record.get({ plain: true }) : record;
}

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function requiredDecimal(value, label, digits = 2) {
  const raw = String(value ?? "").trim();
  const number = Number(raw);
  if (!raw || !Number.isFinite(number) || number < 0) {
    return { error: `${label} must be a non-negative number.` };
  }
  return { value: number.toFixed(digits) };
}

function optionalDecimal(value, label, digits = 3) {
  const raw = String(value ?? "").trim();
  if (!raw) return { value: null };
  if (!new RegExp(`^\\d+(?:\\.\\d{1,${digits}})?$`).test(raw)) {
    return { error: `${label} must have at most ${digits} decimal places.` };
  }
  const number = Number(raw);
  if (!Number.isFinite(number) || number < 0) {
    return { error: `${label} must be a non-negative number.` };
  }
  return { value: number.toFixed(digits) };
}

function quantityToUnits(value) {
  const raw = String(value ?? "0").trim();
  const match = /^(\d+)(?:\.0+)?$/.exec(raw);
  if (!match) throw new Error("Amount must be a whole number.");
  return BigInt(match[1]);
}

function unitsToQuantity(value) {
  return String(value);
}

function formatQuantity(value) {
  const raw = String(value ?? "0");
  return raw.includes(".") ? raw.replace(/0+$/, "").replace(/\.$/, "") : raw;
}

function optionalWhole(value, label) {
  const raw = String(value ?? "").trim();
  if (!raw) return { value: null };
  const number = Number(raw);
  if (!Number.isInteger(number) || number < 0) {
    return { error: `${label} must be a whole number.` };
  }
  return { value: String(number) };
}

function parseCategoryId(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return { error: "Choose an active category. Create one in Master data if none are available." };
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return { error: "Choose a valid category." };
  return { value: id };
}

function parseExpiry(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return { value: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { error: "Expiry date must use YYYY-MM-DD format." };
  const date = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    return { error: "Enter a valid expiry date." };
  }
  return { value: raw };
}

function normalizeDateInput(value) {
  const raw = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

function parseDateBoundary(value, endOfDay) {
  if (!value) return null;
  const time = endOfDay ? "23:59:59.999" : "00:00:00.000";
  const date = new Date(`${value}T${time}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toISOString().replace("T", " ").slice(0, 16);
}

function formatDateOnly(value) {
  if (!value) return "—";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function moneyFrom(quantity, unitCost) {
  const cost = Number(unitCost || 0);
  if (!cost) return null;
  return (Math.round(Math.abs(Number(quantity || 0)) * cost * 100) / 100).toFixed(2);
}

function uploadedFilePath(publicUrl) {
  if (typeof publicUrl !== "string" || !publicUrl.startsWith(UPLOAD_PREFIX)) return null;
  const filename = publicUrl.slice(UPLOAD_PREFIX.length);
  if (
    !filename ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("..") ||
    path.basename(filename) !== filename
  ) {
    return null;
  }
  return path.join(UPLOAD_DIR, filename);
}

async function deleteUploadedFile(file) {
  if (!file?.filename) return;
  const filename = path.basename(file.filename);
  if (filename !== file.filename) return;
  try {
    await fs.unlink(path.join(UPLOAD_DIR, filename));
  } catch {
    // The upload is already gone; nothing else to do.
  }
}

async function deleteStoredImage(publicUrl) {
  const filePath = uploadedFilePath(publicUrl);
  if (!filePath) return;
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("[inventory] Could not remove old image:", error.message);
  }
}

function friendlyError(error) {
  if (!error) return null;
  if (error.userFacing) return error.message;
  if (error.name === "SequelizeUniqueConstraintError") {
    return "That SKU is already in use. Please choose a different SKU.";
  }
  if (error.name === "SequelizeValidationError") {
    const details = Array.isArray(error.errors) ? error.errors.map((item) => item.message).join(" ") : "";
    return details || "Please check the form values and try again.";
  }
  const message = String(error.message || "");
  if (
    message.startsWith("Insufficient stock") ||
    message.startsWith("Quantity must be") ||
    message.startsWith("Amount must be a whole number")
  ) {
    return message;
  }
  return null;
}

async function categoryOptions() {
  return Category.findAll({
    where: { status: "active", is_archived: false },
    attributes: ["id", "name"],
    order: [["name", "ASC"]],
    raw: true
  });
}

async function categoryIsAvailable(id) {
  if (!id) return true;
  return Boolean(await Category.findOne({ where: { id, status: "active", is_archived: false }, attributes: ["id"] }));
}

async function productOptions() {
  const rows = await Product.findAll({
    where: { status: "active", is_archived: false },
    attributes: ["id", "sku", "name", "stock", "status"],
    order: [["name", "ASC"]],
    raw: true
  });
  return rows.map((row) => ({
    ...row,
    stockDisplay: formatQuantity(row.stock),
    statusLabel: row.status === "active" ? "Active" : "Archived"
  }));
}

async function performerNames(movements) {
  const ids = [...new Set(movements.map((row) => parseId(row.performed_by)).filter(Boolean))];
  if (ids.length === 0) return new Map();
  const users = await User.findAll({ where: { id: ids }, attributes: ["id", "full_name"], raw: true });
  return new Map(users.map((user) => [user.id, user.full_name]));
}

function decorateProduct(record) {
  const plain = toPlain(record);
  const status = stockStatus(plain);
  const costBasis = Number(plain.cost) || Number(plain.price) || 0;
  return {
    ...plain,
    catalogStatus: plain.status,
    status,
    statusMeta: STATUS_META[status],
    stockDisplay: formatQuantity(plain.stock),
    reorderDisplay: formatQuantity(plain.reorder_level),
    priceDisplay: Number(plain.price || 0).toFixed(2),
    costDisplay: Number(plain.cost || 0).toFixed(2),
    value: (Math.round(Number(plain.stock || 0) * costBasis * 100) / 100).toFixed(2),
    expiryLabel: formatDateOnly(plain.expiry_date),
    categoryName: plain.category?.name || "Uncategorized"
  };
}

function presentMovement(record, names) {
  const plain = toPlain(record);
  const quantity = Number(plain.quantity || 0);
  const unitCostDisplay = plain.unit_cost == null ? null : Number(plain.unit_cost).toFixed(2);
  return {
    ...plain,
    quantityDisplay: `${quantity > 0 ? "+" : ""}${Math.round(quantity)}`,
    quantityAbsolute: String(Math.abs(Math.round(quantity))),
    isDecrease: quantity < 0,
    unitCostDisplay,
    value: moneyFrom(quantity, unitCostDisplay),
    performedByName: names.get(parseId(plain.performed_by)) || "—",
    createdAtLabel: formatDate(plain.created_at),
    productName: plain.product?.name || "Unknown product",
    productSku: plain.product?.sku || "—"
  };
}

router.get("/", ...requireManager, asyncRoute(async (req, res) => {
  const requestedFilter = String(req.query.filter || "all");
  const statusFilter = ["all", "ok", "low", "out", "high", "expired"].includes(requestedFilter) ? requestedFilter : "all";
  const requestedSort = String(req.query.sort || "stock");
  const sortKey = requestedSort === "status" || SORT_COLUMNS[requestedSort] ? requestedSort : "stock";
  const direction = String(req.query.dir || "asc").toLowerCase() === "desc" ? "DESC" : "ASC";

  const records = await Product.findAll({
    where: { status: "active", is_archived: false },
    include: [{ model: Category, as: "category", attributes: ["id", "name"], required: false }],
    order: sortKey === "status" ? [["name", "ASC"]] : [[SORT_COLUMNS[sortKey], direction]]
  });

  let products = records.map(decorateProduct);
  if (sortKey === "status") {
    products = products.sort((a, b) => {
      const delta = STATUS_PRIORITY[b.status] - STATUS_PRIORITY[a.status];
      return direction === "ASC" ? -delta : delta;
    });
  }

  const metrics = inventoryMetrics(products);
  metrics.lowStock = metrics.lowStock.map((row) => ({
    ...row,
    statusMeta: STATUS_META[row.status],
    stockDisplay: formatQuantity(row.stock),
    reorderDisplay: formatQuantity(row.reorder_level)
  }));

  const visibleProducts = statusFilter === "all" ? products : products.filter((row) => row.status === statusFilter);

  const sortLinks = {};
  for (const key of [...Object.keys(SORT_COLUMNS), "status"]) {
    const nextDir = sortKey === key && direction === "ASC" ? "desc" : "asc";
    const params = new URLSearchParams({ sort: key, dir: nextDir });
    if (statusFilter !== "all") params.set("filter", statusFilter);
    sortLinks[key] = `/inventory?${params}`;
  }

  const filterLinks = {};
  for (const key of ["all", "ok", "low", "out", "high", "expired"]) {
    const params = new URLSearchParams({ filter: key, sort: sortKey, dir: direction });
    filterLinks[key] = `/inventory?${params}`;
  }

  const canEditProduct = req.user.role === "admin";
  const addProductForm = canEditProduct
    ? {
        isModal: true,
        product: null,
        values: { availability: true, amount: "0", cost: "0", reorder_level: "0" },
        categories: await categoryOptions()
      }
    : null;

  return res.render("inventory/index", {
    title: "Inventory | KitChain",
    description: "Stock levels, expiry, and adjustments.",
    products: visibleProducts,
    metrics,
    statusFilter,
    sortKey,
    direction,
    sortLinks,
    filterLinks,
    canManage: canManage(req),
    canEditProduct,
    addProductForm
  });
}));

router.get("/add", ...requireAdmin, asyncRoute(async (req, res) => {
  return res.render("inventory/form", {
    title: "Add product | KitChain",
    description: "Create a catalog item and set its starting stock amount.",
    product: null,
    values: { availability: true, amount: "0", cost: "0", reorder_level: "0" },
    categories: await categoryOptions(),
    isEdit: false,
    canManage: canManage(req)
  });
}));

router.post("/add", ...requireAdmin, uploadProductImage, asyncRoute(async (req, res) => {
  const wantsJson = String(req.get("accept") || "").includes("application/json");
  const fail = async (message) => {
    await deleteUploadedFile(req.file);
    if (wantsJson) {
      // Do not queue a flash for fetch submissions: the modal shows the message
      // immediately, and the fallback audit middleware reads this local instead.
      res.locals.error_msg = [message];
      return res.status(400).json({ ok: false, error: message });
    }
    req.flash("error_msg", message);
    return res.redirect("/inventory/add");
  };

  const body = req.body || {};
  const name = String(body.name || "").trim();
  if (!name) return fail("Product name is required.");

  const price = requiredDecimal(body.price, "Price");
  if (price.error) return fail(price.error);

  const cost = optionalDecimal(body.cost, "Cost", 2);
  if (cost.error) return fail(cost.error);
  const reorderLevel = optionalWhole(body.reorder_level, "Reorder level");
  if (reorderLevel.error) return fail(reorderLevel.error);

  const category = parseCategoryId(body.category_id);
  if (category.error) return fail(category.error);
  if (!(await categoryIsAvailable(category.value))) return fail("Choose an active category.");

  const amount = optionalWhole(body.amount, "Amount");
  if (amount.error) return fail(amount.error);
  const initialAmount = amount.value ?? "0";
  const initialAmountUnits = quantityToUnits(initialAmount);

  const expiry = parseExpiry(body.expiry_date);
  if (expiry.error) return fail(expiry.error);

  const sku = String(body.sku || "").trim() || `SKU-${Date.now()}-${randomBytes(3).toString("hex")}`;
  const imageUrl = req.file ? `/uploads/${req.file.filename}` : null;
  const payload = {
    sku,
    category_id: category.value,
    name,
    description: String(body.description || "").trim() || null,
    price: price.value,
    cost: cost.value ?? "0.00",
    reorder_level: reorderLevel.value ?? "0",
    unit: "pcs",
    pack_size: null,
    amount_per_unit: null,
    amount_unit: null,
    expiry_date: expiry.value,
    image_url: imageUrl,
    availability: initialAmountUnits > 0n && body.availability === "on",
    status: "active",
    stock: "0"
  };

  try {
    const product = await sequelize.transaction(async (transaction) => {
      const created = await Product.create(payload, { transaction });
      if (initialAmountUnits > 0n) {
        await applyStockMovement({
          productId: created.id,
          movementType: "purchase",
          quantity: initialAmount,
          unitCost: cost.value ?? "0.00",
          referenceType: "ProductCreated",
          referenceId: created.id,
          performedBy: req.user.id,
          note: "Starting amount",
          transaction
        });
      }
      await writeAudit({
        req,
        action: "INVENTORY_ADDED",
        entityType: "Product",
        entityId: created.id,
        details: { sku: created.sku, name: created.name, price: created.price, cost: created.cost },
        transaction
      });
      return created;
    });
    req.flash("success_msg", `Added ${product.name} to inventory.`);
    if (wantsJson) return res.json({ ok: true, redirect: "/inventory" });
    return res.redirect("/inventory");
  } catch (error) {
    await deleteUploadedFile(req.file);
    const message = friendlyError(error);
    if (message) {
      if (wantsJson) {
        res.locals.error_msg = [message];
        return res.status(400).json({ ok: false, error: message });
      }
      req.flash("error_msg", message);
      return res.redirect("/inventory/add");
    }
    throw error;
  }
}));

router.get("/edit/:id", ...requireAdmin, asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) {
    req.flash("error_msg", "Product not found.");
    return res.redirect("/inventory");
  }

  const product = await Product.findByPk(id);
  if (!product || product.is_archived || product.status === "archived") {
    req.flash("error_msg", "Product not found.");
    return res.redirect("/inventory");
  }

  const plain = toPlain(product);
  return res.render("inventory/form", {
    title: `Edit ${plain.name} | KitChain`,
    description: "Update product details and amount. Stock changes are recorded as inventory movements.",
    product: plain,
    values: { ...plain, stockDisplay: formatQuantity(plain.stock), amount: formatQuantity(plain.stock) },
    categories: await categoryOptions(),
    isEdit: true,
    canManage: canManage(req)
  });
}));

router.post("/edit/:id", ...requireAdmin, uploadProductImage, asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  const redirectTo = id ? `/inventory/edit/${id}` : "/inventory";
  const fail = async (message) => {
    await deleteUploadedFile(req.file);
    req.flash("error_msg", message);
    return res.redirect(redirectTo);
  };

  if (!id) return fail("Product not found.");
  const product = await Product.findByPk(id);
  if (!product || product.is_archived || product.status === "archived") return fail("Product not found.");

  const body = req.body || {};
  const name = String(body.name || "").trim();
  if (!name) return fail("Product name is required.");

  const price = requiredDecimal(body.price, "Price");
  if (price.error) return fail(price.error);

  const cost = optionalDecimal(body.cost, "Cost", 2);
  if (cost.error) return fail(cost.error);
  const reorderLevel = optionalWhole(body.reorder_level, "Reorder level");
  if (reorderLevel.error) return fail(reorderLevel.error);

  const category = parseCategoryId(body.category_id);
  if (category.error) return fail(category.error);
  if (!(await categoryIsAvailable(category.value))) return fail("Choose an active category.");

  const amount = optionalWhole(body.amount, "Amount");
  if (amount.error) return fail(amount.error);

  const expiry = parseExpiry(body.expiry_date);
  if (expiry.error) return fail(expiry.error);

  const oldImageUrl = product.image_url || null;
  const imageUrl = req.file ? `/uploads/${req.file.filename}` : oldImageUrl;
  const nextStockValue = amount.value ?? String(product.stock ?? "0");
  const nextStockUnits = quantityToUnits(nextStockValue);
  const requestedAvailability = nextStockUnits > 0n && body.availability === "on";
  const payload = {
    sku: String(body.sku || "").trim() || product.sku,
    category_id: category.value,
    name,
    description: String(body.description || "").trim() || null,
    price: price.value,
    cost: cost.value ?? String(product.cost ?? "0.00"),
    reorder_level: reorderLevel.value ?? unitsToQuantity(quantityToUnits(product.reorder_level ?? "0")),
    unit: product.unit || "pcs",
    pack_size: product.pack_size,
    amount_per_unit: product.amount_per_unit,
    amount_unit: product.amount_unit,
    expiry_date: expiry.value,
    image_url: imageUrl,
    availability: requestedAvailability
  };

  try {
    await sequelize.transaction(async (transaction) => {
      const lockedProduct = await Product.findByPk(product.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!lockedProduct || lockedProduct.is_archived || lockedProduct.status === "archived") {
        throw new Error("Product not found.");
      }
      const currentStockValue = String(lockedProduct.stock ?? "0");
      await lockedProduct.update(payload, { transaction });
      const currentStockUnits = quantityToUnits(currentStockValue);
      const stockDeltaUnits = nextStockUnits - currentStockUnits;
      if (stockDeltaUnits !== 0n) {
        await applyStockMovement({
          productId: lockedProduct.id,
          movementType: "adjustment",
          quantity: unitsToQuantity(stockDeltaUnits),
          referenceType: "ProductEdit",
          referenceId: product.id,
          performedBy: req.user.id,
          note: "Inventory amount updated",
          transaction
        });
        await writeAudit({
          req,
          action: "STOCK_ADJUSTED",
          entityType: "Product",
          entityId: lockedProduct.id,
          details: { previous_stock: currentStockValue, new_stock: nextStockValue },
          transaction
        });
      }
      await Product.update({ availability: requestedAvailability }, { where: { id: lockedProduct.id }, transaction });
      await writeAudit({
        req,
        action: "INVENTORY_UPDATED",
        entityType: "Product",
        entityId: lockedProduct.id,
        details: { sku: payload.sku, name: payload.name, price: payload.price, cost: payload.cost },
        transaction
      });
    });
    if (req.file && oldImageUrl && oldImageUrl !== imageUrl) {
      await deleteStoredImage(oldImageUrl);
    }
    req.flash("success_msg", `Updated ${product.name}.`);
    return res.redirect("/inventory");
  } catch (error) {
    await deleteUploadedFile(req.file);
    const message = friendlyError(error);
    if (message) {
      req.flash("error_msg", message);
      return res.redirect(redirectTo);
    }
    throw error;
  }
}));

router.post("/archive/:id", ...requireAdmin, asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  const fail = (message) => {
    req.flash("error_msg", message);
    return res.redirect("/inventory");
  };

  if (!id) return fail("Product not found.");
  const product = await Product.findByPk(id);
  if (!product) return fail("Product not found.");
  if (product.status === "archived") return fail("That product is already archived.");

  try {
    product.status = "archived";
    product.is_archived = true;
    product.archived_at = new Date();
    product.archived_by = req.user.id;
    await product.save();
    await writeAudit({
      req,
      action: "INVENTORY_ARCHIVED",
      entityType: "Product",
      entityId: product.id,
      details: { sku: product.sku, name: product.name }
    });
    req.flash("success_msg", `${product.name} was archived.`);
  } catch (error) {
    const message = friendlyError(error);
    if (message) return fail(message);
    throw error;
  }

  return res.redirect("/inventory");
}));

router.get("/waste", ...requireManager, asyncRoute(async (req, res) => {
  const productId = parseId(req.query.product_id);
  const filters = {
    product_id: productId || "",
    from: normalizeDateInput(req.query.from),
    to: normalizeDateInput(req.query.to)
  };

  const where = { movement_type: "waste" };
  if (productId) where.product_id = productId;
  const fromDate = parseDateBoundary(filters.from, false);
  const toDate = parseDateBoundary(filters.to, true);
  if (fromDate || toDate) {
    where.created_at = {};
    if (fromDate) where.created_at[Op.gte] = fromDate;
    if (toDate) where.created_at[Op.lte] = toDate;
  }

  const records = await StockMovement.findAll({
    where,
    include: [{ model: Product, as: "product", attributes: ["id", "sku", "name"], required: false }],
    order: [["created_at", "DESC"], ["id", "DESC"]]
  });
  const names = await performerNames(records);
  const movements = records.map((row) => presentMovement(row, names));
  const totalLossCents = movements.reduce(
    (sum, row) => sum + Math.round(Number(row.quantityAbsolute) * Number(row.unitCostDisplay || 0) * 100),
    0
  );

  return res.render("inventory/waste", {
    title: "Waste log | KitChain",
    description: "Spoilage and waste history.",
    movements,
    totalLoss: (totalLossCents / 100).toFixed(2),
    products: await productOptions(),
    filters,
    canManage: canManage(req)
  });
}));

router.post("/waste", ...requireManager, asyncRoute(async (req, res) => {
  const fail = (message) => {
    req.flash("error_msg", message);
    return res.redirect("/inventory/waste");
  };

  const productId = parseId(req.body?.product_id);
  if (!productId) return fail("Select a valid product.");

  let result;
  try {
    result = await sequelize.transaction(async (transaction) => logWaste({
      productId,
      quantity: req.body?.quantity,
      reason: req.body?.reason,
      performedBy: req.user.id,
      transaction
    }));
  } catch (error) {
    const message = friendlyError(error);
    if (message) return fail(message);
    throw error;
  }

  await writeAudit({
    req,
    action: "WASTE_LOGGED",
    entityType: "Product",
    entityId: productId,
    details: {
      movement_id: result.movementId,
      sku: result.sku,
      quantity: result.quantity,
      reason: result.reason,
      loss_value: result.lossValue,
      note: result.note
    }
  });
  req.flash("success_msg", `Logged waste for ${result.productName}. Loss value ₱${result.lossValue}.`);
  return res.redirect("/inventory/waste");
}));

router.get("/movements", ...requireManager, asyncRoute(async (req, res) => {
  const requestedType = String(req.query.type || "all");
  const type = MOVEMENT_TYPES.includes(requestedType) ? requestedType : "all";
  const productId = parseId(req.query.product_id);
  const filters = {
    type,
    product_id: productId || "",
    from: normalizeDateInput(req.query.from),
    to: normalizeDateInput(req.query.to)
  };

  const where = {};
  if (type !== "all") where.movement_type = type;
  if (productId) where.product_id = productId;
  const fromDate = parseDateBoundary(filters.from, false);
  const toDate = parseDateBoundary(filters.to, true);
  if (fromDate || toDate) {
    where.created_at = {};
    if (fromDate) where.created_at[Op.gte] = fromDate;
    if (toDate) where.created_at[Op.lte] = toDate;
  }

  const records = await StockMovement.findAll({
    where,
    include: [{ model: Product, as: "product", attributes: ["id", "sku", "name"], required: false }],
    order: [["created_at", "DESC"], ["id", "DESC"]]
  });
  const names = await performerNames(records);
  const movements = records.map((row) => presentMovement(row, names));

  return res.render("inventory/movements", {
    title: "Stock movements | KitChain",
    description: "Complete stock ledger across purchases, sales, adjustments, waste, voids, and returns.",
    movements,
    products: await productOptions(),
    movementTypes: MOVEMENT_TYPES,
    filters,
    canManage: canManage(req)
  });
}));

export default router;
