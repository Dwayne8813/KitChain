import "dotenv/config";
import mysql from "mysql2/promise";

const BASE = process.env.APP_URL || "http://127.0.0.1:3000";

function cookieFrom(response, previous = "") {
  const cookies = new Map(
    previous.split(";").map((item) => item.trim()).filter(Boolean).map((item) => {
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

const loginPage = await request("/login");
let cookie = cookieFrom(loginPage);
const loginToken = /name="_csrf"\s+value="([^"]+)"/.exec(await loginPage.text())?.[1];
const login = await request("/login", {
  method: "POST",
  headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    _csrf: loginToken,
    email: process.env.ADMIN_EMAIL || "admin@kitchain.local",
    password: process.env.ADMIN_PASSWORD || ""
  })
});
cookie = cookieFrom(login, cookie);
console.log(`login -> ${login.status}`);

const addPage = await request("/inventory/add", { headers: { cookie } });
const token = /name="_csrf"\s+value="([^"]+)"/.exec(await addPage.text())?.[1];
const name = `QA Product ${Date.now()}`;
const create = await request("/inventory/add", {
  method: "POST",
  headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    _csrf: token,
    name,
    category_id: "",
    sku: "",
    price: "123.45",
    amount: "8",
    expiry_date: "2027-12-31",
    description: "Created by the inventory verification script.",
    availability: "on"
  })
});
console.log(`create -> ${create.status} ${create.headers.get("location") || ""}`);

const list = await request("/inventory", { headers: { cookie } });
console.log(`list contains product -> ${(await list.text()).includes(name)}`);

const db = await mysql.createConnection({
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "KitChain"
});
const [products] = await db.query("SELECT id, sku, name, price, stock, expiry_date, availability FROM products WHERE name = ?", [name]);
const [movements] = await db.query(
  "SELECT movement_type, quantity, reference_type FROM stock_movements WHERE product_id = ? ORDER BY id DESC",
  [products[0]?.id]
);
console.log("product ->", JSON.stringify(products[0]));
console.log("stock movements ->", JSON.stringify(movements));
await db.end();
