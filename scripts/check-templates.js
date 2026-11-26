import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import hbs from "hbs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const viewsDir = path.join(root, "views");
const partialsDir = path.join(viewsDir, "partials");

hbs.registerHelper("eq", (a, b) => a === b);
hbs.registerHelper("neq", (a, b) => a !== b);
hbs.registerHelper("currency", (value) => `₱${Number(value || 0).toFixed(2)}`);
hbs.registerHelper("includes", (list, value) => Array.isArray(list) && list.map(Number).includes(Number(value)));

for (const file of fs.readdirSync(partialsDir).filter((name) => name.endsWith(".xian"))) {
  hbs.registerPartial(path.basename(file, ".xian"), fs.readFileSync(path.join(partialsDir, file), "utf8"));
}

// Module-owned partial registered by modules/reservations/routes.js at runtime.
hbs.registerPartial(
  "reservationStatusBadge",
  fs.readFileSync(path.join(viewsDir, "reservations", "status-badge.xian"), "utf8")
);

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return walk(full);
    return full.endsWith(".xian") ? [full] : [];
  });
}

const files = walk(viewsDir);
for (const file of files) {
  hbs.compile(fs.readFileSync(file, "utf8"))({});
}
console.log(`Compiled and rendered ${files.length} Handlebars templates.`);
