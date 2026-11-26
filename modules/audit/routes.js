import { Op, col, fn } from "sequelize";
import { Router } from "express";
import { AuditLog, User } from "../../models/index.js";
import { requireAdmin } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "Audit log";
  next();
});
const PAGE_SIZE = 50;
const EXPORT_LIMIT = 10000;

function clean(value, max = 120) {
  return String(value || "").trim().slice(0, max);
}

function buildWhere(query) {
  const where = {};

  const action = clean(query.action);
  if (action) where.action = { [Op.like]: `%${action}%` };

  const entityType = clean(query.entity_type);
  if (entityType) where.entity_type = { [Op.like]: `%${entityType}%` };

  const userId = Number(query.user_id);
  if (Number.isInteger(userId) && userId > 0) where.user_id = userId;

  const from = clean(query.from, 10);
  const to = clean(query.to, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
    where.created_at = {
      [Op.between]: [new Date(`${from}T00:00:00.000Z`), new Date(`${to}T23:59:59.999Z`)]
    };
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    where.created_at = { [Op.gte]: new Date(`${from}T00:00:00.000Z`) };
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    where.created_at = { [Op.lte]: new Date(`${to}T23:59:59.999Z`) };
  }

  return where;
}

function querySuffix(query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query || {})) {
    if (key === "page" || value === undefined || value === null || value === "") continue;
    params.append(key, String(value));
  }
  const encoded = params.toString();
  return encoded ? `&${encoded}` : "";
}

function flatten(row) {
  const plain = row.get({ plain: true });
  return {
    ...plain,
    actor_name: plain.actor?.full_name || plain.actor?.email || (plain.user_id ? `User #${plain.user_id}` : "System"),
    details_json: plain.details ? JSON.stringify(plain.details) : ""
  };
}

function csvCell(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

router.get("/", requireAdmin, asyncRoute(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const where = buildWhere(req.query);

  const [{ count, rows }, actions, entityTypes] = await Promise.all([
    AuditLog.findAndCountAll({
      where,
      include: [{ model: User, as: "actor", attributes: ["id", "full_name", "email"] }],
      order: [["id", "DESC"]],
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE
    }),
    AuditLog.findAll({
      attributes: [[fn("DISTINCT", col("action")), "action"]],
      order: [[col("action"), "ASC"]],
      raw: true
    }),
    AuditLog.findAll({
      attributes: [[fn("DISTINCT", col("entity_type")), "entity_type"]],
      where: { entity_type: { [Op.ne]: null } },
      order: [[col("entity_type"), "ASC"]],
      raw: true
    })
  ]);

  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);

  res.render("audit/index", {
    title: "Audit log | KitChain",
    logs: rows.map(flatten),
    actions: actions.map((item) => item.action).filter(Boolean),
    entityTypes: entityTypes.map((item) => item.entity_type).filter(Boolean),
    filters: {
      action: clean(req.query.action),
      entity_type: clean(req.query.entity_type),
      user_id: req.query.user_id || "",
      from: clean(req.query.from, 10),
      to: clean(req.query.to, 10)
    },
    pagination: {
      page: currentPage,
      totalPages,
      total: count,
      prevPage: Math.max(1, currentPage - 1),
      nextPage: Math.min(totalPages, currentPage + 1),
      hasPrev: currentPage > 1,
      hasNext: currentPage < totalPages,
      suffix: querySuffix(req.query)
    }
  });
}));

router.get("/export", requireAdmin, asyncRoute(async (req, res) => {
  const rows = await AuditLog.findAll({
    where: buildWhere(req.query),
    include: [{ model: User, as: "actor", attributes: ["id", "full_name", "email"] }],
    order: [["id", "DESC"]],
    limit: EXPORT_LIMIT
  });

  const header = ["id", "created_at", "user_id", "actor", "action", "entity_type", "entity_id", "ip_address", "details"].map(csvCell).join(",");
  const lines = rows.map((row) => {
    const log = flatten(row);
    return [
      log.id,
      log.created_at?.toISOString?.() || log.created_at,
      log.user_id,
      log.actor_name,
      log.action,
      log.entity_type,
      log.entity_id,
      log.ip_address,
      log.details_json
    ].map(csvCell).join(",");
  });

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="kitchain-audit-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`\uFEFF${[header, ...lines].join("\r\n")}\r\n`);
}));

export default router;
