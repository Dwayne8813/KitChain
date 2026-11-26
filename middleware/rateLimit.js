const buckets = new Map();

export function rateLimit({ windowMs = 15 * 60 * 1000, max = 20, prefix = "generic" } = {}) {
  return (req, res, next) => {
    const key = `${prefix}:${req.ip || "unknown"}`;
    const now = Date.now();
    let record = buckets.get(key);
    if (!record || now - record.startedAt > windowMs) {
      record = { startedAt: now, count: 0 };
      buckets.set(key, record);
    }
    record.count += 1;
    if (record.count > max) {
      return res.status(429).render("error", {
        title: "Too many requests | KitChain",
        message: "Too many attempts. Please try again later.",
        status: 429
      });
    }
    return next();
  };
}
