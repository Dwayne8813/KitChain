import { writeAudit } from "../utils/audit.js";

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const SECURITY_PREFIXES = [
  "/login",
  "/logout",
  "/register",
  "/reset-password",
  "/forgot-password",
  "/account",
  "/admin",
  "/audit",
  "/master-data"
];

const HISTORY_PREFIXES = [
  "/pos",
  "/purchases",
  "/inventory",
  "/reservations",
  "/orders",
  "/requests",
  "/cart",
  "/checkout",
  "/menu"
];

function pathnameOf(req) {
  const raw = String(req.originalUrl || req.url || "/");
  const withoutQuery = raw.split("?")[0];
  return withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`;
}

function hasPrefix(pathname, prefixes) {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function categoryFor(pathname) {
  if (pathname === "/inventory/waste" || pathname.startsWith("/inventory/waste/")) return "waste";
  if (hasPrefix(pathname, SECURITY_PREFIXES)) return "security";
  if (hasPrefix(pathname, HISTORY_PREFIXES)) return "history";
  return "activity";
}

function actionName(method, pathname, category) {
  const route = pathname
    .split("/")
    .filter(Boolean)
    .map((part) => part.replace(/[^a-z0-9]+/gi, "_"))
    .join("_")
    .toUpperCase();
  return `${category.toUpperCase()}_${method}_${route || "ROOT"}`.slice(0, 100);
}

function lastMessage(value) {
  if (Array.isArray(value)) return value.length ? String(value[value.length - 1]) : "";
  return value ? String(value) : "";
}

function localsNotification(res) {
  const error = lastMessage(res.locals?.error_msg);
  if (error) return { type: "error_msg", message: error };
  const success = lastMessage(res.locals?.success_msg);
  if (success) return { type: "success_msg", message: success };
  return null;
}

/**
 * Every state-changing request is recorded in the audit log. Routes that call
 * writeAudit already produce a richer semantic entry (for example
 * "ORDER_CREATED" or "WASTE_LOGGED"); this middleware only fills the gaps so
 * simple actions such as cart updates, failed logins, or logouts are still
 * traceable without duplicating the detailed entries.
 */
export function actionAudit(req, res, next) {
  if (!STATE_CHANGING.has(req.method)) return next();

  const outgoing = [];
  const originalFlash = req.flash;
  if (typeof originalFlash === "function") {
    req.flash = function (type, message) {
      if (message !== undefined) {
        outgoing.push({ type: String(type), message: String(message) });
      }
      return originalFlash.apply(this, arguments);
    };
  }

  res.on("finish", () => {
    if (req.auditRecorded) return;

    const pathname = pathnameOf(req);
    const category = categoryFor(pathname);
    const notification = outgoing[outgoing.length - 1] || localsNotification(res) || null;
    const succeeded = res.statusCode < 400 && notification?.type !== "error_msg";
    const user = req.user || null;

    // Fire-and-forget: writeAudit catches its own errors so it can never
    // break the response that has already been sent to the browser.
    writeAudit({
      req,
      userId: user?.id ?? req.session?.userId ?? null,
      action: actionName(req.method, pathname, category),
      entityType: "Request",
      details: {
        category,
        method: req.method,
        path: pathname,
        status: res.statusCode,
        outcome: succeeded ? "success" : "failure",
        notification_type: notification?.type ?? null,
        message: notification?.message ?? null
      }
    });
  });

  return next();
}
