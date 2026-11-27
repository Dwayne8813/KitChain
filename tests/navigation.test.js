import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import hbs from "hbs";
import { getSidebarGroups, SIDEBAR_ITEMS } from "../config/navigation.js";

process.env.SESSION_SECRET ||= "test-session-secret-only-for-tests";
process.env.NODE_ENV = "test";
const { default: app } = await import("../index.js");

const root = path.dirname(fileURLToPath(import.meta.url));
const headerTemplate = hbs.handlebars.compile(
  fs.readFileSync(path.join(root, "../views/partials/header.xian"), "utf8")
);

async function withServer(callback) {
  const server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const { port } = server.address();
  try {
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function renderSidebar(role, activePath = "/") {
  return headerTemplate({
    isAuthenticated: true,
    currentUser: { full_name: "Test User", role },
    csrfToken: "test-token",
    sidebarGroups: getSidebarGroups(role, activePath)
  });
}

function sidebarLinks(role) {
  return getSidebarGroups(role).flatMap((group) => group.items);
}

test("sidebar profiles expose only links allowed for each role", () => {
  const managerHtml = renderSidebar("manager");
  const cashierHtml = renderSidebar("cashier");
  const staffHtml = renderSidebar("staff");
  const customerHtml = renderSidebar("customer");
  const adminHtml = renderSidebar("admin");

  assert.match(adminHtml, /href="\/admin\/users"/);
  assert.match(adminHtml, /href="\/reservations\/reports"/);
  assert.doesNotMatch(managerHtml, /href="\/admin\/users"|href="\/admin\/settings"|href="\/audit"|href="\/master-data\/archive"|href="\/reservations\/reports"/);

  assert.match(staffHtml, /href="\/admin\/orders"/);
  assert.match(staffHtml, /href="\/reservations"/);
  assert.deepEqual(getSidebarGroups("staff").map((group) => group.label), ["Overview", "Work", "My Records", "Account"]);
  assert.deepEqual(getSidebarGroups("cashier").map((group) => group.label), ["Overview", "Work", "My Records", "Account"]);
  assert.deepEqual(getSidebarGroups("customer").map((group) => group.label), ["Browse", "My Activity", "Account"]);
  assert.doesNotMatch(cashierHtml, /href="\/admin\/orders"|href="\/admin\/requests"|href="\/reservations"/);
  assert.match(cashierHtml, /href="\/hr\/my-attendance"/);

  assert.match(customerHtml, /href="\/menu"/);
  assert.match(customerHtml, /href="\/cart"/);
  assert.doesNotMatch(customerHtml, /href="\/pos"|href="\/inventory|href="\/purchases|href="\/master-data|href="\/admin\/|href="\/audit|href="\/hr\//);
  assert.doesNotMatch(customerHtml, /My attendance|My payroll/);
});

test("active navigation matches the most specific module path", () => {
  const groups = getSidebarGroups("admin", "/inventory/edit/12");
  const activeItems = groups.flatMap((group) => group.items.filter((item) => item.active));

  assert.equal(activeItems.length, 1);
  assert.equal(activeItems[0].href, "/inventory");
  assert.match(renderSidebar("admin", "/inventory/edit/12"), /href="\/inventory" aria-current="page"/);
});

test("every sidebar destination resolves without a forbidden or missing response", async () => {
  await withServer(async (baseUrl) => {
    for (const role of ["admin", "manager", "staff", "cashier", "customer"]) {
      for (const item of sidebarLinks(role)) {
        if (!item.href) continue;
        const response = await fetch(`${baseUrl}${item.href}`, { redirect: "manual" });
        assert.notEqual(response.status, 403, `${role} sidebar destination ${item.href} returned 403`);
        assert.notEqual(response.status, 404, `${role} sidebar destination ${item.href} returned 404`);
      }
    }

    for (const item of SIDEBAR_ITEMS) {
      assert.ok(item.guard, `missing route guard metadata for ${item.label}`);
    }
  });
});
