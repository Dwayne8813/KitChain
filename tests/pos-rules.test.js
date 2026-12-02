process.env.SESSION_SECRET ||= "test-session-secret-only-for-tests";

import test from "node:test";
import assert from "node:assert/strict";

const { calculateOrderTotals } = await import("../services/checkout.js");
const { canVoidOrder } = await import("../services/pos.js");
const { requireAdmin, requirePosUser } = await import("../middleware/auth.js");
const { localDate, localMidnightUtc, addLocalDays } = await import("../utils/timezone.js");
const { stockStatus, inventoryMetrics } = await import("../services/waste.js");
const { calculatePurchaseLineTotal } = await import("../services/purchases.js");
const { safeReturnTo } = await import("../utils/urls.js");
const { allowedOrderStatuses, validateOrderTransition } = await import("../services/orderLifecycle.js");
const { canChangeManagedUserRole, canPermanentlyDeleteManagedUser } = await import("../services/userAdminRules.js");
const { formatDashboardDate } = await import("../services/dashboard.js");

test("POS totals apply discount before configured tax using exact cents", () => {
  const totals = calculateOrderTotals(
    [
      { unitPrice: "120.00", quantity: 2 },
      { unitPrice: "19.95", quantity: 1 }
    ],
    { taxRate: "0.12", discountType: "amount", discountValue: "10.00" }
  );

  assert.equal(totals.subtotal, "259.95");
  assert.equal(totals.discount, "10.00");
  assert.equal(totals.tax, "29.99");
  assert.equal(totals.total, "279.94");
});

test("POS percentage discount is bounded and rounded to cents", () => {
  const totals = calculateOrderTotals(
    [{ unitPrice: "19.99", quantity: 3 }],
    { taxRate: "0", discountType: "percent", discountValue: "12.5" }
  );

  assert.equal(totals.discount, "7.50");
  assert.equal(totals.total, "52.47");
  assert.throws(
    () => calculateOrderTotals([{ unitPrice: "10.00", quantity: 1 }], { discountType: "percent", discountValue: "100.01" }),
    /must not exceed 100%/
  );
});

test("online totals add configured fees and compute tax in integer cents", () => {
  const totals = calculateOrderTotals(
    [{ unitPrice: "100.00", quantity: 1 }],
    { taxRate: "0.12", deliveryFee: "2.50", serviceCharge: "1.00" }
  );
  assert.equal(totals.tax, "12.00");
  assert.equal(totals.deliveryFee, "2.50");
  assert.equal(totals.serviceCharge, "1.00");
  assert.equal(totals.total, "115.50");
});

test("return-to accepts only same-site relative paths", () => {
  assert.equal(safeReturnTo("/orders/42?tab=items"), "/orders/42?tab=items");
  assert.equal(safeReturnTo("//attacker.example/path"), null);
  assert.equal(safeReturnTo("https://attacker.example/path"), null);
  assert.equal(safeReturnTo("/\\\\attacker.example/path"), null);
});

test("online order transitions enforce staff scope, payment settlement, and delivery type", () => {
  const pending = { status: "pending", order_type: "pickup" };
  assert.deepEqual(allowedOrderStatuses(pending, "staff"), []);
  assert.throws(
    () => validateOrderTransition(pending, "approved", { role: "admin", payment: { method: "gcash", status: "pending" } }),
    /Approve only after GCash is verified/
  );
  assert.doesNotThrow(
    () => validateOrderTransition(pending, "approved", { role: "admin", payment: { method: "cash_on_delivery", status: "pending" } })
  );
  assert.deepEqual(allowedOrderStatuses({ status: "approved" }, "staff"), ["preparing"]);
  assert.throws(
    () => validateOrderTransition({ status: "ready", order_type: "pickup" }, "out_for_delivery", { role: "admin" }),
    /Pickup orders/
  );
});

test("POS checkout roles include staff but exclude customer; destructive access is admin-only", () => {
  function authorize(guards, role) {
    let status;
    let nextCalled = false;
    const response = { status(code) { status = code; return this; }, render() {} };
    guards[guards.length - 1]({ user: { role } }, response, () => { nextCalled = true; });
    return { status, nextCalled };
  }

  for (const role of ["admin", "manager", "cashier", "staff"]) {
    assert.equal(authorize(requirePosUser, role).nextCalled, true);
  }
  assert.deepEqual(authorize(requirePosUser, "customer"), { status: 403, nextCalled: false });
  assert.equal(authorize(requireAdmin, "manager").status, 403);
  assert.equal(authorize(requireAdmin, "admin").nextCalled, true);
});

test("POS void is available to staff roles and only voidable orders", () => {
  function authorize(guards, role) {
    let status;
    let nextCalled = false;
    const response = { status(code) { status = code; return this; }, render() {} };
    guards[guards.length - 1]({ user: { role } }, response, () => { nextCalled = true; });
    return { status, nextCalled };
  }

  for (const role of ["admin", "manager", "cashier", "staff"]) {
    assert.equal(authorize(requirePosUser, role).nextCalled, true);
  }
  assert.deepEqual(authorize(requirePosUser, "customer"), { status: 403, nextCalled: false });

  assert.equal(canVoidOrder("completed"), true);
  assert.equal(canVoidOrder("approved"), true);
  assert.equal(canVoidOrder("ready"), true);
  assert.equal(canVoidOrder("void"), false);
  assert.equal(canVoidOrder("pending"), false);
});

test("admin user management prevents self-role changes and changes to other admins", () => {
  assert.equal(canChangeManagedUserRole({ actorId: 1, targetId: 1, targetRole: "admin", nextRole: "staff" }), false);
  assert.equal(canChangeManagedUserRole({ actorId: 1, targetId: 2, targetRole: "admin", nextRole: "manager" }), false);
  assert.equal(canChangeManagedUserRole({ actorId: 1, targetId: 2, targetRole: "admin", nextRole: "admin" }), true);
  assert.equal(canChangeManagedUserRole({ actorId: 1, targetId: 2, targetRole: "staff", nextRole: "manager" }), true);
  assert.equal(canPermanentlyDeleteManagedUser({ actorId: 1, targetId: 1, targetRole: "admin" }), false);
  assert.equal(canPermanentlyDeleteManagedUser({ actorId: 1, targetId: 2, targetRole: "admin" }), false);
  assert.equal(canPermanentlyDeleteManagedUser({ actorId: 1, targetId: 2, targetRole: "staff" }), true);
});

test("business-day helpers use the configured local timezone around UTC midnight", () => {
  assert.equal(localDate(new Date("2026-02-01T16:00:00.000Z"), "Asia/Manila"), "2026-02-02");
  assert.equal(localMidnightUtc("2026-02-02", "Asia/Manila").toISOString(), "2026-02-01T16:00:00.000Z");
  assert.equal(addLocalDays("2026-02-28", 1), "2026-03-01");
});

test("dashboard date formatting handles invalid legacy timestamps without failing the page", () => {
  assert.equal(formatDashboardDate("not-a-date"), "Date unavailable");
  assert.match(formatDashboardDate(new Date("2026-11-27T03:27:05.000Z")), /2026/);
});

test("inventory uses reorder thresholds, identifies high stock, and values quantities in exact cents", () => {
  assert.equal(stockStatus({ stock: "0.000", reorder_level: "2.000" }), "out");
  assert.equal(stockStatus({ stock: "2.000", reorder_level: "2.000" }), "low");
  assert.equal(stockStatus({ stock: "5.001", reorder_level: "2.500" }), "high");
  assert.equal(stockStatus({ stock: "3.000", reorder_level: "2.000" }), "ok");
  assert.equal(
    inventoryMetrics([{ stock: "2.500", cost: "12.34", reorder_level: "1.000" }]).totalValue,
    "30.85"
  );
});

test("purchase line totals multiply whole quantities using exact cents", () => {
  assert.equal(calculatePurchaseLineTotal("3", "3.50"), "10.50");
  assert.throws(() => calculatePurchaseLineTotal("1.25", "3.50"), /whole number/);
});
