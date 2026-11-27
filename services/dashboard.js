import { sequelize, Order, OrderItem, Payment, Product, Category, User } from "../models/index.js";
import { localDate, localMidnightUtc, addLocalDays, localWeekStart } from "../utils/timezone.js";
import { config } from "../config/env.js";

const ACTIVE_ORDER_SQL = "status NOT IN ('void','rejected','cancelled')";

function percentageChange(current, previous) {
  const previousValue = Number(previous || 0);
  if (previousValue === 0) return "—";
  const change = ((Number(current || 0) - previousValue) / previousValue) * 100;
  return `${change > 0 ? "+" : ""}${change.toFixed(1)}%`;
}

export function formatDashboardDate(value) {
  if (!value) return "Date unavailable";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: config.timezone,
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

export async function getDashboardData() {
  const today = localDate();
  const yesterday = addLocalDays(today, -1);
  const todayStart = localMidnightUtc(today);
  const tomorrowStart = localMidnightUtc(addLocalDays(today, 1));
  const yesterdayStart = localMidnightUtc(yesterday);
  const weekStart = localWeekStart(today);
  const weekDates = Array.from({ length: 7 }, (_value, index) => addLocalDays(weekStart, index));
  const replacements = {
    todayStart,
    tomorrowStart,
    yesterdayStart
  };
  const weekCases = weekDates.map((date, index) => {
    replacements[`weekStart${index}`] = localMidnightUtc(date);
    replacements[`weekEnd${index}`] = localMidnightUtc(addLocalDays(date, 1));
    return `COALESCE(SUM(CASE WHEN o.created_at >= :weekStart${index} AND o.created_at < :weekEnd${index} AND o.${ACTIVE_ORDER_SQL} THEN o.total_amount ELSE 0 END), 0) AS day${index}`;
  });
  const [summaryRows, paymentRows, productRows, lowStock, latestOrders, activeProductCount, activeCategoryCount, storefrontRows] = await Promise.all([
    sequelize.query(
      `SELECT
         COALESCE(SUM(CASE WHEN o.created_at >= :todayStart AND o.created_at < :tomorrowStart AND o.${ACTIVE_ORDER_SQL} THEN o.total_amount ELSE 0 END), 0) AS todaySales,
         COALESCE(SUM(CASE WHEN o.created_at >= :yesterdayStart AND o.created_at < :todayStart AND o.${ACTIVE_ORDER_SQL} THEN o.total_amount ELSE 0 END), 0) AS yesterdaySales,
         SUM(CASE WHEN o.created_at >= :todayStart AND o.created_at < :tomorrowStart AND o.${ACTIVE_ORDER_SQL} THEN 1 ELSE 0 END) AS todayOrders,
         SUM(CASE WHEN o.created_at >= :yesterdayStart AND o.created_at < :todayStart AND o.${ACTIVE_ORDER_SQL} THEN 1 ELSE 0 END) AS yesterdayOrders,
         AVG(CASE WHEN o.created_at >= :todayStart AND o.created_at < :tomorrowStart AND o.${ACTIVE_ORDER_SQL} THEN o.total_amount ELSE NULL END) AS averageOrderValue,
         AVG(CASE WHEN o.created_at >= :yesterdayStart AND o.created_at < :todayStart AND o.${ACTIVE_ORDER_SQL} THEN o.total_amount ELSE NULL END) AS yesterdayAverageOrderValue,
         ${weekCases.join(",\n         ")}
       FROM orders o`,
      { replacements }
    ).then(([rows]) => rows),
    sequelize.query(
      `SELECT p.method, COUNT(DISTINCT o.id) AS orderCount, COALESCE(SUM(o.total_amount), 0) AS total
       FROM orders o
       INNER JOIN payments p ON p.order_id = o.id
       WHERE o.created_at >= :todayStart AND o.created_at < :tomorrowStart
         AND o.${ACTIVE_ORDER_SQL}
       GROUP BY p.method
       ORDER BY total DESC`,
      { replacements: { todayStart, tomorrowStart } }
    ).then(([rows]) => rows),
    sequelize.query(
      `SELECT oi.product_id AS productId, oi.product_name AS name,
              COALESCE(SUM(oi.quantity), 0) AS quantity,
              COALESCE(SUM(oi.subtotal), 0) AS revenue
       FROM order_items oi
       INNER JOIN orders o ON o.id = oi.order_id
       WHERE o.created_at >= :todayStart AND o.created_at < :tomorrowStart
         AND o.${ACTIVE_ORDER_SQL}
       GROUP BY oi.product_id, oi.product_name
       ORDER BY quantity DESC, revenue DESC
       LIMIT 5`,
      { replacements: { todayStart, tomorrowStart } }
    ).then(([rows]) => rows),
    sequelize.query(
      `SELECT p.id, p.name, p.stock, p.reorder_level, c.name AS category_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.status = 'active' AND p.is_archived = 0 AND p.stock <= p.reorder_level
       ORDER BY p.stock ASC, p.name ASC
       LIMIT 8`
    ).then(([rows]) => rows),
    Order.findAll({
      include: [
        { model: Payment, as: "payment", attributes: ["method"], required: false },
        { model: User, as: "cashier", attributes: ["full_name"], required: false }
      ],
      order: [["created_at", "DESC"], ["id", "DESC"]],
      limit: 8
    }),
    Product.count({ where: { status: "active", is_archived: false } }),
    Category.count({ where: { status: "active", is_archived: false } }),
    sequelize.query(
      `SELECT
         (SELECT COUNT(*) FROM products WHERE status = 'active' AND is_archived = 0) AS activeProducts,
         (SELECT COUNT(*) FROM products WHERE status = 'archived' OR is_archived = 1) AS archivedProducts,
         (SELECT COUNT(*) FROM users WHERE role = 'customer' AND status = 'active') AS customers,
         (SELECT COUNT(*) FROM orders) AS orders,
         (SELECT COUNT(*) FROM orders WHERE status = 'pending') AS pendingOrders,
         (SELECT COUNT(*) FROM payments WHERE status = 'pending') AS pendingPayments,
         (SELECT COUNT(*) FROM service_requests WHERE request_type = 'catering' AND status = 'pending') AS pendingCatering,
         (SELECT COUNT(*) FROM service_requests WHERE request_type = 'delivery' AND status = 'pending') AS pendingDelivery`
    ).then(([rows]) => rows)
  ]);
  const summary = summaryRows[0] || {};
  const sales = String(summary.todaySales || "0.00");
  const orders = Number(summary.todayOrders || 0);
  const weeklySales = weekDates.map((date, index) => ({
    date,
    label: new Intl.DateTimeFormat("en", { timeZone: config.timezone, weekday: "short" }).format(localMidnightUtc(date)),
    total: String(summary[`day${index}`] || "0.00")
  }));
  const maxWeeklySales = Math.max(...weeklySales.map((day) => Number(day.total)), 0);

  return {
    today: {
      sales,
      orders,
      averageOrderValue: String(summary.averageOrderValue || "0.00"),
      salesChange: percentageChange(sales, summary.yesterdaySales),
      ordersChange: percentageChange(orders, summary.yesterdayOrders),
      averageOrderValueChange: percentageChange(summary.averageOrderValue, summary.yesterdayAverageOrderValue)
    },
    weeklySales: weeklySales.map((day) => ({
      ...day,
      barWidth: maxWeeklySales > 0 ? Math.max(3, (Number(day.total) / maxWeeklySales) * 100) : 0
    })),
    payments: paymentRows.map((row) => ({
      method: row.method,
      total: String(row.total || "0.00"),
      orderCount: Number(row.orderCount || 0)
    })),
    topProducts: productRows.map((row) => ({
      ...row,
      quantity: String(row.quantity),
      revenue: String(row.revenue)
    })),
    lowStock: lowStock.map(({ category_name: categoryName, ...product }) => ({
      ...product,
      category: { name: categoryName }
    })),
    latestOrders: latestOrders.map((record) => {
      const order = record.get({ plain: true });
      return {
        ...order,
        displayCreatedAt: formatDashboardDate(order.createdAt ?? order.created_at)
      };
    }),
    activeProductCount,
    activeCategoryCount,
    storefront: storefrontRows[0] || {}
  };
}
