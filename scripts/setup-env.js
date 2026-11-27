import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const examplePath = path.join(root, ".env.example");
const envPath = path.join(root, ".env");
const example = await readFile(examplePath, "utf8");
const contents = example.replace(
  /^SESSION_SECRET=.*$/m,
  `SESSION_SECRET=${randomBytes(32).toString("hex")}`
);

try {
  await writeFile(envPath, contents, { flag: "wx" });
} catch (error) {
  if (error.code === "EEXIST") {
    throw new Error(".env already exists; refusing to overwrite it.");
  }
  throw error;
}

console.log("Created .env with a fresh SESSION_SECRET. Review its database settings before migrating.");
