import bcrypt from "bcryptjs";
import { Op } from "sequelize";
import { Router } from "express";
import { Category, Product, User, sequelize } from "../../models/index.js";
import { ROLES } from "../../models/user.js";
import { StorefrontSetting } from "../../models/system.js";
import { requireAdmin } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { uploadGcashQr } from "../../middleware/upload.js";
import { getStorefrontSettings } from "../../models/system.js";
import { resolvePaymentAsset } from "../../config/paths.js";
import { writeAudit } from "../../utils/audit.js";
import { canChangeManagedUserRole, canPermanentlyDeleteManagedUser } from "../../services/userAdminRules.js";

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "Administration";
  next();
});

const PAGE_SIZE = 50;
const STAFF_ROLES = Object.freeze(["admin", "manager", "cashier", "staff"]);

function clean(value, max = 255) {
  return String(value ?? "").trim().slice(0, max);
}

function parseIds(value) {
  const raw = Array.isArray(value) ? value : String(value || "").split(/[\s,]+/);
  return [...new Set(raw.map((item) => Number(item)).filter((id) => Number.isSafeInteger(id) && id > 0))];
}

function parsePositiveId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function flashAndRedirect(req, res, message, url) {
  req.flash("error_msg", message);
  return res.redirect(url);
}

async function settingsView(req, res) {
  const [storeSettings, products, categories] = await Promise.all([
    getStorefrontSettings(),
    Product.findAll({ where: { status: "active" }, order: [["name", "ASC"]] }),
    Category.findAll({ where: { status: "active" }, order: [["name", "ASC"]] })
  ]);

  return res.render("admin/settings", {
    title: "Storefront settings | KitChain",
    storeSettings,
    gcashQrAvailable: Boolean(resolvePaymentAsset(storeSettings.gcash_qr_image)),
    products: products.map((product) => product.get({ plain: true })),
    categories: categories.map((category) => category.get({ plain: true })),
    roles: ROLES
  });
}

router.get(
  "/settings",
  requireAdmin,
  asyncRoute(async (req, res) => settingsView(req, res))
);

router.post(
  "/settings",
  requireAdmin,
  uploadGcashQr,
  asyncRoute(async (req, res) => {
    const existing = await getStorefrontSettings();
    const headline = clean(req.body.hero_headline, 180);
    const subtitle = clean(req.body.hero_subtitle, 500);
    const ctaLabel = clean(req.body.hero_cta_label, 60);
    const heroImage = clean(req.body.hero_image_url, 2048);
    const accountName = clean(req.body.gcash_account_name, 150);
    const gcashNumber = clean(req.body.gcash_number, 30);

    if (!headline || !subtitle || !ctaLabel || !heroImage || !accountName) {
      req.flash("error_msg", "Please complete all required storefront fields.");
      return res.redirect("/admin/settings");
    }

    try {
      await StorefrontSetting.update(
        {
          hero_headline: headline,
          hero_subtitle: subtitle,
          hero_cta_label: ctaLabel,
          hero_image_url: heroImage,
          featured_product_ids: parseIds(req.body.featured_product_ids).slice(0, 4),
          hidden_product_ids: parseIds(req.body.hidden_product_ids),
          featured_category_ids: parseIds(req.body.featured_category_ids),
          gcash_account_name: accountName,
          gcash_number: gcashNumber || null,
          gcash_qr_image: req.file
            ? req.file.filename
            : (resolvePaymentAsset(existing.gcash_qr_image) ? existing.gcash_qr_image : null)
        },
        { where: { id: 1 } }
      );
      await writeAudit({
        req,
        action: "STOREFRONT_SETTINGS_UPDATED",
        entityType: "StorefrontSetting",
        entityId: 1,
        details: { gcash_qr_uploaded: Boolean(req.file) }
      });
      req.flash("success_msg", "Storefront settings saved.");
      return res.redirect("/admin/settings");
    } catch (error) {
      return flashAndRedirect(req, res, "We could not save those settings. Please try again.", "/admin/settings");
    }
  })
);

router.get(
  "/users",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const where = {};
    const query = clean(req.query.q, 100);
    const role = clean(req.query.role, 30);
    const status = clean(req.query.status, 20);

    if (query) {
      where[Op.or] = [{ full_name: { [Op.substring]: query } }, { email: { [Op.substring]: query } }];
    }
    if (ROLES.includes(role)) where.role = role;
    if (["active", "inactive"].includes(status)) where.status = status;

    const { count, rows } = await User.findAndCountAll({
      where,
      order: [["id", "DESC"]],
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE
    });
    const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE));
    const queryParams = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query || {})) {
      if (key !== "page" && value) queryParams.append(key, String(value));
    }
    const suffix = queryParams.toString() ? `&${queryParams.toString()}` : "";

    res.render("admin/users", {
      title: "Users | KitChain",
      users: rows.map((user) => ({ ...user.get({ plain: true }), isSelf: user.id === req.user.id })),
      roles: ROLES,
      staffRoles: STAFF_ROLES,
      filters: { q: query, role, status },
      pagination: {
        page: Math.min(page, totalPages),
        totalPages,
        total: count,
        prevPage: Math.max(1, page - 1),
        nextPage: Math.min(totalPages, page + 1),
        hasPrev: page > 1,
        hasNext: page < totalPages,
        suffix
      }
    });
  })
);

router.post(
  "/users/:id/role",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = parsePositiveId(req.params.id);
    const role = clean(req.body.role, 30);
    const user = id ? await User.findByPk(id) : null;

    if (!user) return flashAndRedirect(req, res, "That user does not exist.", "/admin/users");
    if (!canChangeManagedUserRole({
      actorId: req.user.id,
      targetId: id,
      targetRole: user.role,
      nextRole: role
    })) {
      return flashAndRedirect(req, res, "You cannot change your own role or demote another administrator.", "/admin/users");
    }
    if (!ROLES.includes(role)) return flashAndRedirect(req, res, "That role is not valid.", "/admin/users");

    const previous = user.role;
    await sequelize.transaction(async (transaction) => {
      await user.update({ role }, { transaction });
      await writeAudit({
        req,
        action: "USER_ROLE_UPDATED",
        entityType: "User",
        entityId: user.id,
        details: { from: previous, to: role },
        transaction
      });
    });
    req.flash("success_msg", `${user.full_name} is now ${role}.`);
    return res.redirect("/admin/users");
  })
);

router.post(
  "/users",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const fullName = clean(req.body.full_name, 150);
    const email = clean(req.body.email, 255).toLowerCase();
    const username = clean(req.body.username, 50) || null;
    const password = String(req.body.password || "");
    const role = clean(req.body.role, 30) || "staff";
    if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return flashAndRedirect(req, res, "Enter a name and a valid email address.", "/admin/users");
    }
    if (password.length < 12) {
      return flashAndRedirect(req, res, "The new user's password must be at least 12 characters.", "/admin/users");
    }
    if (!STAFF_ROLES.includes(role)) {
      return flashAndRedirect(req, res, "Choose a valid staff role.", "/admin/users");
    }

    try {
      const passwordHash = await bcrypt.hash(password, 12);
      const user = await sequelize.transaction(async (transaction) => {
        const created = await User.create({
          full_name: fullName,
          email,
          username,
          password_hash: passwordHash,
          role,
          status: "active"
        }, { transaction });
        await writeAudit({
          req,
          action: "USER_CREATED",
          entityType: "User",
          entityId: created.id,
          details: { email: created.email, role: created.role },
          transaction
        });
        return created;
      });
      req.flash("success_msg", `Created ${user.full_name}'s account.`);
      return res.redirect("/admin/users");
    } catch (error) {
      if (error.name === "SequelizeUniqueConstraintError") {
        return flashAndRedirect(req, res, "That email or username is already in use.", "/admin/users");
      }
      throw error;
    }
  })
);

router.post(
  "/users/:id/delete",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = parsePositiveId(req.params.id);
    const user = id ? await User.findByPk(id) : null;
    if (!user) return flashAndRedirect(req, res, "That user does not exist.", "/admin/users");
    if (!canPermanentlyDeleteManagedUser({
      actorId: req.user.id,
      targetId: id,
      targetRole: user.role
    })) {
      return flashAndRedirect(req, res, "You cannot delete your own account or another administrator.", "/admin/users");
    }

    try {
      await sequelize.transaction(async (transaction) => {
        await user.destroy({ transaction });
        await writeAudit({
          req,
          action: "USER_DELETED",
          entityType: "User",
          entityId: id,
          details: { email: user.email, role: user.role },
          transaction
        });
      });
    } catch (error) {
      if (error.name === "SequelizeForeignKeyConstraintError") {
        return flashAndRedirect(req, res, "This account has retained history and cannot be permanently deleted. Deactivate it instead.", "/admin/users");
      }
      throw error;
    }
    req.flash("success_msg", `${user.full_name}'s account was deleted.`);
    return res.redirect("/admin/users");
  })
);

router.post(
  "/users/:id/status",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = parsePositiveId(req.params.id);
    const status = clean(req.body.status, 20);
    const user = id ? await User.findByPk(id) : null;

    if (!user) return flashAndRedirect(req, res, "That user does not exist.", "/admin/users");
    if (id === req.user.id) return flashAndRedirect(req, res, "You cannot change your own status.", "/admin/users");
    if (!["active", "inactive"].includes(status)) return flashAndRedirect(req, res, "That status is not valid.", "/admin/users");

    const previous = user.status;
    await sequelize.transaction(async (transaction) => {
      await user.update({ status }, { transaction });
      await writeAudit({
        req,
        action: "USER_STATUS_UPDATED",
        entityType: "User",
        entityId: user.id,
        details: { from: previous, to: status },
        transaction
      });
    });
    req.flash("success_msg", `${user.full_name} is now ${status}.`);
    return res.redirect("/admin/users");
  })
);

router.post(
  "/users/:id/profile",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = parsePositiveId(req.params.id);
    const fullName = clean(req.body.full_name, 150);
    const phone = clean(req.body.phone, 30) || null;
    if (!id || !fullName) return flashAndRedirect(req, res, "Enter a valid name and phone number.", "/admin/users");

    await sequelize.transaction(async (transaction) => {
      const user = await User.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user) throw new Error("That user does not exist.");
      const previous = { full_name: user.full_name, phone: user.phone };
      await user.update({ full_name: fullName, phone }, { transaction });
      await writeAudit({
        req,
        action: "USER_PROFILE_UPDATED",
        entityType: "User",
        entityId: user.id,
        details: { before: previous, after: { full_name: fullName, phone } },
        transaction
      });
    });
    req.flash("success_msg", "User profile updated.");
    return res.redirect("/admin/users");
  })
);

router.post(
  "/users/:id/password-reset",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = parsePositiveId(req.params.id);
    const user = id ? await User.findByPk(id) : null;
    if (!user) return flashAndRedirect(req, res, "That user does not exist.", "/admin/users");

    const sent = await sendPasswordResetLink(user, req.user.id);
    await writeAudit({
      req,
      action: "ADMIN_PASSWORD_RESET_REQUESTED",
      entityType: "User",
      entityId: user.id
    });
    req.flash(sent ? "success_msg" : "error_msg", sent
      ? `A password reset link was sent to ${user.email}.`
      : "The reset link could not be emailed. Check the mail configuration and try again.");
    return res.redirect("/admin/users");
  })
);

export default router;
