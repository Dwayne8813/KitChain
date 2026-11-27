const ALL_ROLES = ["admin", "manager", "cashier", "staff", "customer"];

export const SIDEBAR_ITEMS = [
  { group: "Overview", label: "Dashboard", href: "/dashboard", roles: ["admin", "manager", "staff", "cashier"], guard: "requireAuth" },
  { group: "Overview", label: "Notifications", href: "/notifications", roles: ["admin", "manager", "staff", "cashier"], guard: "requireAuth" },

  { group: "Sales & Orders", label: "POS", href: "/pos", roles: ["admin", "manager", "staff", "cashier"], guard: "requirePosUser" },
  { group: "Sales & Orders", label: "Sales reports", href: "/pos/reports", roles: ["admin", "manager", "staff", "cashier"], guard: "requirePosUser" },
  { group: "Sales & Orders", label: "Order queue", href: "/admin/orders", roles: ["admin", "manager", "staff"], guard: "requireStaff" },
  { group: "Sales & Orders", label: "Service requests", href: "/admin/requests", roles: ["admin", "manager", "staff"], guard: "requireStaff" },
  { group: "Sales & Orders", label: "Reservations", href: "/reservations", roles: ["admin", "manager", "staff"], guard: "requireStaff" },
  { group: "Sales & Orders", label: "Reservation reports", href: "/reservations/reports", roles: ["admin"], guard: "requireAdmin" },

  { group: "Inventory & Purchasing", label: "Inventory", href: "/inventory", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "Inventory & Purchasing", label: "Waste log", href: "/inventory/waste", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "Inventory & Purchasing", label: "Stock movements", href: "/inventory/movements", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "Inventory & Purchasing", label: "Purchases", href: "/purchases", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "Inventory & Purchasing", label: "Receive stock", href: "/pos/receive", roles: ["admin", "manager"], guard: "requireManager" },

  { group: "People", label: "Employees", href: "/hr/employees", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "People", label: "Attendance", href: "/hr/attendance", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "People", label: "Payroll", href: "/hr/payroll", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "People", label: "Deductions", href: "/hr/deductions", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "People", label: "Users", href: "/admin/users", roles: ["admin"], guard: "requireAdmin" },

  { group: "System", label: "Master data", href: "/master-data", roles: ["admin", "manager"], guard: "requireManager" },
  { group: "System", label: "Archive", href: "/master-data/archive", roles: ["admin"], guard: "requireAdmin" },
  { group: "System", label: "Audit log", href: "/audit", roles: ["admin"], guard: "requireAdmin" },
  { group: "System", label: "Settings", href: "/admin/settings", roles: ["admin"], guard: "requireAdmin" },

  { group: "My Records", label: "My attendance", href: "/hr/my-attendance", roles: ["staff", "cashier"], guard: "requireAuth" },
  { group: "My Records", label: "My payroll", href: "/hr/my-payroll", roles: ["staff", "cashier"], guard: "requireAuth" },

  { group: "Browse", label: "Home", href: "/", roles: ["customer"], guard: "public" },
  { group: "Browse", label: "Menu", href: "/menu", roles: ["customer"], guard: "public" },
  { group: "Browse", label: "Cart", href: "/cart", roles: ["customer"], guard: "requireStoreCustomer" },
  { group: "Browse", label: "Book a table", href: "/reservations/new", roles: ["customer"], guard: "public" },
  { group: "Browse", label: "Check my booking", href: "/reservations/check", roles: ["customer"], guard: "public" },
  { group: "My Activity", label: "Dashboard", href: "/dashboard", roles: ["customer"], guard: "requireAuth" },
  { group: "My Activity", label: "My orders", href: "/orders", roles: ["customer"], guard: "requireCustomer" },
  { group: "My Activity", label: "My requests", href: "/requests", roles: ["customer"], guard: "requireStoreCustomer" },
  { group: "My Activity", label: "Request catering/delivery", href: "/requests/new", roles: ["customer"], guard: "requireStoreCustomer" },
  { group: "My Activity", label: "Notifications", href: "/notifications", roles: ["customer"], guard: "requireAuth" },

  { group: "Account", label: "My account", href: "/account", roles: ALL_ROLES, guard: "requireAuth", pinned: true },
  { group: "Account", label: "Log out", action: "/logout", method: "post", roles: ALL_ROLES, guard: "requireAuth", pinned: true }
];

function isActivePath(item, activePath) {
  const match = item.match || item.href;
  if (!match) return false;
  if (match === "/") return activePath === "/";
  return activePath === match || activePath.startsWith(`${match}/`);
}

export function getSidebarGroups(role, activePath = "/") {
  if (!ALL_ROLES.includes(role)) return [];

  const items = SIDEBAR_ITEMS
    .filter((item) => item.roles.includes(role))
    .map((item) => ({
      ...item,
      group: ["staff", "cashier"].includes(role) && item.group === "Sales & Orders" ? "Work" : item.group
    }));
  const activeItem = items
    .filter((item) => isActivePath(item, activePath))
    .sort((left, right) => (right.match || right.href || "").length - (left.match || left.href || "").length)[0];
  const groups = [];

  for (const item of items) {
    let group = groups.find((candidate) => candidate.label === item.group);
    if (!group) {
      group = { label: item.group, pinned: Boolean(item.pinned), items: [] };
      groups.push(group);
    }
    group.items.push({ ...item, active: item === activeItem });
  }

  return groups;
}
