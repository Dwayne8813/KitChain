import crypto from "node:crypto";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function csrfProtection(req, res, next) {
  if (!req.session) return next(new Error("CSRF middleware requires express-session."));

  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  }
  res.locals.csrfToken = req.session.csrfToken;

  if (SAFE_METHODS.has(req.method)) return next();

  // Query fallback supports native multipart uploads: express.urlencoded cannot
  // populate req.body before multer runs, but the token can travel in the action URL.
  const submitted = req.body?._csrf || req.query?._csrf || req.get("x-csrf-token") || "";
  const expected = req.session.csrfToken;

  const a = Buffer.from(String(submitted));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).render("error", {
      title: "Invalid request | KitChain",
      message: "The security token was missing or invalid. Please reload the page and try again.",
      status: 403
    });
  }

  return next();
}
