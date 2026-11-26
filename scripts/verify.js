import "dotenv/config";

const BASE = process.env.APP_URL || "http://127.0.0.1:3000";

function cookieFrom(response, previous = "") {
  const cookies = new Map(
    previous
      .split(";")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => {
        const index = item.indexOf("=");
        return [item.slice(0, index), item.slice(index + 1)];
      })
  );
  for (const raw of response.headers.getSetCookie?.() || []) {
    const [pair] = raw.split(";");
    const index = pair.indexOf("=");
    if (index > -1) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1));
  }
  return [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
}

async function request(path, options = {}) {
  return fetch(`${BASE}${path}`, { redirect: "manual", ...options });
}

const publicPaths = ["/", "/login", "/register", "/forgot-password", "/reset-password", "/menu"];
for (const path of publicPaths) {
  const response = await request(path);
  console.log(`PUBLIC ${path} -> ${response.status}`);
}

const loginPage = await request("/login");
let cookie = cookieFrom(loginPage);
const html = await loginPage.text();
const token = /name="_csrf"\s+value="([^"]+)"/.exec(html)?.[1];
if (!token) throw new Error("Could not find CSRF token on login page.");

const body = new URLSearchParams({
  _csrf: token,
  email: process.env.ADMIN_EMAIL || "admin@kitchain.local",
  password: process.env.ADMIN_PASSWORD || ""
});
const login = await request("/login", {
  method: "POST",
  headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
  body
});
cookie = cookieFrom(login, cookie);
console.log(`LOGIN POST -> ${login.status} ${login.headers.get("location") || ""}`);

const protectedPaths = [
  "/dashboard",
  "/pos",
  "/reservations",
  "/reservations/new",
  "/hr/employees",
  "/hr/attendance",
  "/hr/payroll",
  "/inventory",
  "/admin/users",
  "/admin/settings",
  "/audit",
  "/notifications",
  "/orders",
  "/requests"
];

for (const path of protectedPaths) {
  const response = await request(path, { headers: { cookie } });
  const text = await response.text();
  const label = /data-module-label="([^"]+)"/.exec(text)?.[1] || "-";
  console.log(`AUTH ${path} -> ${response.status} label=${label.trim()}`);
}
