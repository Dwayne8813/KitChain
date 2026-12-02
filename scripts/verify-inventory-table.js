import "dotenv/config";
import { readFileSync } from "node:fs";

const BASE = process.env.APP_URL || "http://127.0.0.1:3000";
const IMAGE = "/uploads/1795720162403-481bfee53762da3ad9a355a5.png";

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

const loginPage = await fetch(`${BASE}/login`, { redirect: "manual" });
let cookie = cookieFrom(loginPage);
const token = /name="_csrf"\s+value="([^"]+)"/.exec(await loginPage.text())?.[1];
const login = await fetch(`${BASE}/login`, {
  method: "POST",
  redirect: "manual",
  headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ _csrf: token, email: process.env.ADMIN_EMAIL || "admin@kitchain.local", password: process.env.ADMIN_PASSWORD || "" })
});
cookie = cookieFrom(login, cookie);

const inventory = await fetch(`${BASE}/inventory`, { headers: { cookie } });
const html = await inventory.text();
const menu = await (await fetch(`${BASE}/menu`)).text();
const formSource = readFileSync(new URL("../views/partials/product-form.xian", import.meta.url), "utf8");

const addPage = await fetch(`${BASE}/inventory/add`, { headers: { cookie } });
const addHtml = await addPage.text();
const addToken = /name="_csrf"\s+value="([^"]+)"/.exec(addHtml)?.[1];
const categoryId = /<option value="(\d+)"/.exec(addHtml)?.[1] || "";
const badAmount = await fetch(`${BASE}/inventory/add`, {
  method: "POST",
  redirect: "manual",
  headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    _csrf: addToken,
    name: "Decimal QA",
    price: "10",
    category_id: categoryId,
    amount: "1.5",
    availability: "on"
  })
});
const afterBadAmount = await (await fetch(`${BASE}/inventory/add`, { headers: { cookie } })).text();

const checks = [
  ["inventory status 200", inventory.status === 200],
  ["photo column present", html.includes(">Photo<")],
  ["uploaded image shown in inventory", html.includes(IMAGE)],
  ["sale availability shown", html.includes("For sale")],
  ["description supported in table", readFileSync(new URL("../views/inventory/index.xian", import.meta.url), "utf8").includes("{{description}}")],
  ["reorder column removed", !html.includes("Reorder at")],
  ["cost column removed", !html.includes(">Cost<")],
  ["value column removed", !html.includes(">Value<") && !html.includes("Inventory value")],
  ["photo shown on public menu", menu.includes(IMAGE)],
  ["manual Adjust control removed", !html.includes('name="delta"') && !html.includes(">Adjust<")],
  ["Archive control removed", !/(href|formaction)="\/inventory\/[^"]*\/archive"/.test(html)],
  ["Note field removed", !html.includes('name="note"')],
  ["Edit action kept", html.includes("/inventory/edit/")],
  ["Stock movements sidebar link removed", !html.includes('href="/inventory/movements"')],
  ["Purchases sidebar link removed", !html.includes('href="/purchases"')],
  ["Receive stock sidebar link removed", !html.includes('href="/pos/receive"')],
  ["Audit log sidebar link kept", html.includes('href="/audit"')],
  ["details window available", html.includes('id="productDetails"') && html.includes("js-details") && html.includes("data-description=")],
  ["amount input uses whole numbers", formSource.includes('step="1"')],
  ["decimal amount rejected", badAmount.status === 302 && afterBadAmount.includes("Amount must be a whole number.")]
];
for (const [label, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
