import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PROJECT_ROOT = root;
export const VIEWS_DIR = path.join(root, "views");
export const PARTIALS_DIR = path.join(VIEWS_DIR, "partials");
export const PUBLIC_DIR = path.join(root, "public");
export const UPLOAD_DIR = path.join(PUBLIC_DIR, "uploads");
export const STORAGE_DIR = path.join(root, "storage");
export const RECEIPT_DIR = path.join(STORAGE_DIR, "payment-receipts");
export const PAYMENT_ASSET_DIR = path.join(STORAGE_DIR, "payment-assets");

for (const dir of [UPLOAD_DIR, RECEIPT_DIR, PAYMENT_ASSET_DIR, STORAGE_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Resolve a stored payment asset filename to a real file. Returns null when the
 * name is unsafe or the file is missing, so callers never render a broken image.
 */
export function resolvePaymentAsset(filename) {
  const raw = String(filename || "");
  const safe = path.basename(raw);
  if (!safe || safe !== raw || safe.includes("..")) return null;
  const fullPath = path.join(PAYMENT_ASSET_DIR, safe);
  return fs.existsSync(fullPath) ? fullPath : null;
}
