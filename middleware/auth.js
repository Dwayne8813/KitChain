import { User } from "../models/user.js";

export async function loadCurrentUser(req, res, next) {
  res.locals.currentUser = null;
  res.locals.isAuthenticated = false;
  res.locals.isAdmin = false;
  res.locals.isManager = false;
  res.locals.isStaff = false;
  res.locals.isCashier = false;
  res.locals.isPosUser = false;
  res.locals.isCustomer = false;

  if (!req.session || !req.session.userId) return next();

  try {
    const user = await User.findByPk(req.session.userId);
    if (!user || user.status !== "active") {
      req.session.destroy(() => {});
      return next();
    }

    req.user = user;
    res.locals.currentUser = user;
    res.locals.isAuthenticated = true;
    res.locals.isAdmin = user.role === "admin";
    res.locals.isManager = ["admin", "manager"].includes(user.role);
    res.locals.isStaff = ["admin", "manager", "staff"].includes(user.role);
    res.locals.isCashier = ["admin", "manager", "cashier"].includes(user.role);
    res.locals.isPosUser = ["admin", "manager", "cashier", "staff"].includes(user.role);
    res.locals.isCustomer = user.role === "customer";
    return next();
  } catch (error) {
    return next(error);
  }
}

export async function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) {
    if (req.originalUrl.startsWith("/")) {
      req.session.returnTo = req.originalUrl;
    }
    return res.redirect("/login");
  }
  try {
    const user = req.user || (await User.findByPk(req.session.userId));
    if (!user || user.status !== "active") {
      req.session.destroy(() => {});
      return res.redirect("/login");
    }
    req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireRole(...allowed) {
  const roles = allowed.flat().filter(Boolean);
  return [
    requireAuth,
    (req, res, next) => {
      if (!req.user || !roles.includes(req.user.role)) {
        return res.status(403).render("error", {
          title: "Access denied | KitChain",
          message: "You do not have permission to access this page.",
          status: 403
        });
      }
      return next();
    }
  ];
}

export const requireAdmin = requireRole("admin");
export const requireManager = requireRole("admin", "manager");
export const requireStaff = requireRole("admin", "manager", "staff");
export const requireCashier = requireRole("admin", "manager", "cashier");
export const requirePosUser = requireRole("admin", "manager", "cashier", "staff");
export const requireCustomer = requireRole("customer");
