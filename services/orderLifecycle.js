const ADMIN_TRANSITIONS = Object.freeze({
  pending: ["approved", "rejected", "cancelled"],
  approved: ["preparing", "cancelled"],
  preparing: ["ready"],
  ready: ["out_for_delivery", "completed"],
  out_for_delivery: ["completed"]
});

export function allowedOrderStatuses(order, role) {
  if (role === "admin") return ADMIN_TRANSITIONS[order.status] || [];
  if (role !== "staff") return [];
  if (order.status === "approved") return ["preparing"];
  if (order.status === "preparing") return ["ready"];
  if (order.status === "ready" && order.order_type === "delivery") return ["out_for_delivery"];
  return [];
}

export function validateOrderTransition(order, nextStatus, { role, payment }) {
  if (!allowedOrderStatuses(order, role).includes(nextStatus)) {
    throw new Error(`Cannot change an order from ${order.status} to ${nextStatus || "that status"}.`);
  }
  if (nextStatus === "out_for_delivery" && order.order_type !== "delivery") {
    throw new Error("Pickup orders cannot be marked out for delivery.");
  }
  if (nextStatus === "approved" &&
      !(payment?.method === "cash_on_delivery" ||
        (payment?.method === "gcash" && payment.status === "verified"))) {
    throw new Error("Approve only after GCash is verified or cash on delivery is selected.");
  }
}
