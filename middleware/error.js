export function notFound(req, res) {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "Not found" });
  }
  return res.status(404).render("error", {
    title: "Not found | KitChain",
    message: "We could not find that page.",
    status: 404
  });
}

export function errorHandler(error, req, res, _next) {
  console.error("[KitChain] Request failed:", error);
  const status = Number(error.status || error.statusCode || 500);
  if (req.path.startsWith("/api/")) {
    return res.status(status).json({ error: status === 500 ? "Internal server error" : error.message });
  }
  return res.status(status).render("error", {
    title: "Something went wrong | KitChain",
    message: status === 500 ? "Something went wrong. Please try again." : error.message,
    status
  });
}

export function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}
