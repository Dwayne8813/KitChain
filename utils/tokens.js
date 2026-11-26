import crypto from "node:crypto";

export function generateToken(bytes = 32) {
  const raw = crypto.randomBytes(bytes).toString("hex");
  return { raw, hash: hashToken(raw) };
}

export function hashToken(raw) {
  return crypto.createHash("sha256").update(String(raw)).digest("hex");
}

export function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}
