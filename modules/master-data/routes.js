import { Router } from "express";
import { Op } from "sequelize";
import { sequelize } from "../../models/index.js";
import { Category, Customer, Product, Supplier } from "../../models/index.js";
import { requireAdmin, requireManager } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { writeAudit } from "../../utils/audit.js";

const router = Router();

const RECORDS = {
  category: { model: Category, fields: ["name", "description", "status"] },
  customer: { model: Customer, fields: ["name", "phone", "email", "address", "status"] },
  supplier: { model: Supplier, fields: ["name", "contact_person", "email", "phone", "address", "status"] }
};

function clean(value, maxLength) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function recordType(value) {
  return Object.prototype.hasOwnProperty.call(RECORDS, value) ? value : null;
}

function recordValues(type, body) {
  const values = {};
  for (const field of RECORDS[type].fields) {
    const maxLength = field === "description" || field === "address" ? 500 : 150;
    const value = clean(body[field], maxLength);
    if (field === "status") {
      if (!["active", "inactive"].includes(value)) throw new Error("Choose a valid active/inactive status.");
      values[field] = value;
    } else {
      values[field] = value || null;
    }
  }
  if (!values.name) throw new Error("A name is required.");
  if (type === "customer" && !values.phone) throw new Error("A customer phone number is required.");
  return values;
}

function fail(req, res, message, path) {
  req.flash("error_msg", message);
  return res.redirect(path);
}

router.get("/", ...requireManager, asyncRoute(async (req, res) => {
  const type = recordType(String(req.query.type || "category")) || "category";
  const query = clean(req.query.q, 100);
  const where = { is_archived: false };
  if (query) {
    where[Op.or] = [{ name: { [Op.substring]: query } }];
    if (type === "customer") where[Op.or].push({ phone: { [Op.substring]: query } });
  }
  const records = await RECORDS[type].model.findAll({ where, order: [["name", "ASC"]], limit: 200 });
  return res.render("admin/master-data", {
    title: "Master data | KitChain",
    type,
    query,
    records: records.map((record) => record.get({ plain: true }))
  });
}));

router.post("/:type", ...requireAdmin, asyncRoute(async (req, res) => {
  const type = recordType(req.params.type);
  if (!type) return fail(req, res, "Unknown master-data type.", "/master-data");
  try {
    const record = await RECORDS[type].model.create(recordValues(type, req.body));
    await writeAudit({
      req,
      action: "MASTER_DATA_CREATED",
      entityType: type,
      entityId: record.id,
      details: { name: record.name }
    });
    req.flash("success_msg", `${type} created.`);
  } catch (error) {
    req.flash("error_msg", error.name === "SequelizeUniqueConstraintError" ? "A record with that unique value already exists." : error.message);
  }
  return res.redirect(`/master-data?type=${type}`);
}));

router.post("/:type/:id", ...requireAdmin, asyncRoute(async (req, res) => {
  const type = recordType(req.params.type);
  const id = positiveId(req.params.id);
  if (!type || !id) return fail(req, res, "Invalid master-data record.", "/master-data");
  const record = await RECORDS[type].model.findByPk(id);
  if (!record || record.is_archived) return fail(req, res, "Master-data record not found.", `/master-data?type=${type}`);
  try {
    const values = recordValues(type, req.body);
    await record.update(values);
    await writeAudit({
      req,
      action: "MASTER_DATA_UPDATED",
      entityType: type,
      entityId: record.id,
      details: { name: record.name }
    });
    req.flash("success_msg", `${type} updated.`);
  } catch (error) {
    req.flash("error_msg", error.name === "SequelizeUniqueConstraintError" ? "A record with that unique value already exists." : error.message);
  }
  return res.redirect(`/master-data?type=${type}`);
}));

router.post("/:type/:id/archive", ...requireAdmin, asyncRoute(async (req, res) => {
  const type = recordType(req.params.type);
  const id = positiveId(req.params.id);
  if (!type || !id) return fail(req, res, "Invalid master-data record.", "/master-data");
  const record = await RECORDS[type].model.findByPk(id);
  if (!record || record.is_archived) return fail(req, res, "Master-data record not found or already archived.", `/master-data?type=${type}`);
  record.is_archived = true;
  record.archived_at = new Date();
  await record.save();
  await writeAudit({
    req,
    action: "MASTER_DATA_ARCHIVED",
    entityType: type,
    entityId: record.id,
    details: { name: record.name }
  });
  req.flash("success_msg", `${type} archived.`);
  return res.redirect(`/master-data?type=${type}`);
}));

router.get("/archive", ...requireAdmin, asyncRoute(async (req, res) => {
  const query = clean(req.query.q, 100);
  const archived = (fields) => {
    const where = {
      [Op.or]: [{ is_archived: true }, { archived_at: { [Op.ne]: null } }]
    };
    if (fields.some((field) => field === "status")) {
      where[Op.or].push({ status: "archived" });
    }
    if (query) {
      where[Op.and] = [{
        [Op.or]: fields.filter((field) => field !== "status").map((field) => ({
          [field]: { [Op.substring]: query }
        }))
      }];
    }
    return where;
  };
  const [categories, products, customers, suppliers] = await Promise.all([
    Category.findAll({ where: archived(["name"]), order: [["name", "ASC"]] }),
    Product.findAll({ where: archived(["name", "sku", "status"]), order: [["name", "ASC"]] }),
    Customer.findAll({ where: archived(["name", "phone", "email"]), order: [["name", "ASC"]] }),
    Supplier.findAll({ where: archived(["name", "phone", "email"]), order: [["name", "ASC"]] })
  ]);
  return res.render("admin/archive", {
    title: "Archive center | KitChain",
    query,
    groups: [
      { type: "category", label: "Categories", records: categories.map((item) => item.get({ plain: true })) },
      { type: "product", label: "Products", records: products.map((item) => item.get({ plain: true })) },
      { type: "customer", label: "Customers", records: customers.map((item) => item.get({ plain: true })) },
      { type: "supplier", label: "Suppliers", records: suppliers.map((item) => item.get({ plain: true })) }
    ]
  });
}));

router.post("/archive/:type/:id/restore", ...requireAdmin, asyncRoute(async (req, res) => {
  const type = req.params.type === "product" ? "product" : recordType(req.params.type);
  const id = positiveId(req.params.id);
  const model = type === "product" ? Product : type ? RECORDS[type].model : null;
  if (!model || !id) return fail(req, res, "Invalid archived record.", "/master-data/archive");
  try {
    await sequelize.transaction(async (transaction) => {
      const record = await model.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!record || (!record.is_archived && !record.archived_at && record.status !== "archived")) {
        const error = new Error("Archived record not found.");
        error.userFacing = true;
        throw error;
      }
      if (type === "product" && record.category_id) {
        const category = await Category.findByPk(record.category_id, {
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        if (!category || category.status !== "active" || category.is_archived) {
          const error = new Error("Activate the product category before restoring this product.");
          error.userFacing = true;
          throw error;
        }
      }
      record.is_archived = false;
      record.archived_at = null;
      if (type === "product") {
        record.status = "active";
        if (Number(record.stock) <= 0) record.availability = false;
      }
      await record.save({ transaction });
      await writeAudit({
        req,
        action: "MASTER_DATA_RESTORED",
        entityType: type,
        entityId: record.id,
        details: { name: record.name },
        transaction
      });
      req.flash("success_msg", `${record.name} restored.`);
    });
  } catch (error) {
    if (!error.userFacing) throw error;
    req.flash("error_msg", error.message);
  }
  return res.redirect("/master-data/archive");
}));

router.post("/archive/:type/:id/delete", ...requireAdmin, asyncRoute(async (req, res) => {
  const type = req.params.type === "product" ? "product" : recordType(req.params.type);
  const id = positiveId(req.params.id);
  const model = type === "product" ? Product : type ? RECORDS[type].model : null;
  if (!model || !id) return fail(req, res, "Invalid archived record.", "/master-data/archive");

  try {
    await sequelize.transaction(async (transaction) => {
      const record = await model.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!record || (!record.is_archived && !record.archived_at && record.status !== "archived")) {
        throw new Error("Archived record not found.");
      }
      await writeAudit({
        req,
        action: "MASTER_DATA_PERMANENTLY_DELETED",
        entityType: type,
        entityId: id,
        details: { name: record.name },
        transaction
      });
      await record.destroy({ transaction });
    });
    req.flash("success_msg", "Archived record permanently deleted.");
  } catch (error) {
    req.flash("error_msg", error.name === "SequelizeForeignKeyConstraintError"
      ? "This record is referenced by existing history and cannot be permanently deleted."
      : error.message);
  }
  return res.redirect("/master-data/archive");
}));

export default router;