import "dotenv/config";

const isProduction = process.env.NODE_ENV === "production";
const sessionSecret = process.env.SESSION_SECRET || "";
const port = Number(process.env.PORT || 3000);
const rawAppUrl = process.env.APP_URL || `http://localhost:${port}`;

if (sessionSecret.length < 32) {
  throw new Error("SESSION_SECRET must be configured with at least 32 characters.");
}

let appUrl;
try {
  const parsedAppUrl = new URL(rawAppUrl);
  if (!["http:", "https:"].includes(parsedAppUrl.protocol) || parsedAppUrl.username || parsedAppUrl.password) {
    throw new Error();
  }
  if (isProduction && parsedAppUrl.protocol !== "https:") {
    throw new Error("APP_URL must use HTTPS in production.");
  }
  appUrl = parsedAppUrl.toString().replace(/\/$/, "");
} catch (error) {
  if (error.message === "APP_URL must use HTTPS in production.") throw error;
  throw new Error("APP_URL must be a valid HTTP(S) URL.");
}

const taxRate = Number(process.env.POS_TAX_RATE || 0.12);
if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1) {
  throw new Error("POS_TAX_RATE must be a number between 0 and 1.");
}

const onlineTaxRate = Number(process.env.ECOMMERCE_TAX_RATE || process.env.POS_TAX_RATE || 0.12);
if (!Number.isFinite(onlineTaxRate) || onlineTaxRate < 0 || onlineTaxRate > 1) {
  throw new Error("ECOMMERCE_TAX_RATE must be a number between 0 and 1.");
}

function readMoney(name, fallback) {
  const value = process.env[name] || fallback;
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
    throw new Error(`${name} must be a non-negative amount with at most two decimal places.`);
  }
  return value.includes(".") ? value.padEnd(value.indexOf(".") + 3, "0") : `${value}.00`;
}

export const config = Object.freeze({
  nodeEnv: process.env.NODE_ENV || "development",
  isProduction,
  timezone: process.env.APP_TIMEZONE || "Asia/Manila",
  port,
  appUrl,

  db: Object.freeze({
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    name: process.env.DB_NAME || "KitChain",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || ""
  }),

  sessionSecret,

  admin: Object.freeze({
    email: process.env.ADMIN_EMAIL || "admin@kitchain.local",
    name: process.env.ADMIN_NAME || "Administrator"
  }),

  pos: Object.freeze({ taxRate }),
  ecommerce: Object.freeze({
    taxRate: onlineTaxRate,
    deliveryFee: readMoney("DELIVERY_FEE", "0.00"),
    serviceCharge: readMoney("SERVICE_CHARGE", "0.00")
  }),

  mail: Object.freeze({
    host: process.env.MAIL_HOST || "smtp.gmail.com",
    port: Number(process.env.MAIL_PORT || 587),
    secure: process.env.MAIL_SECURE === "true",
    user: process.env.MAIL_USER || "",
    password: process.env.MAIL_PASSWORD || "",
    fromName: process.env.MAIL_FROM_NAME || "KitChain",
    fromAddress: process.env.MAIL_FROM_ADDRESS || process.env.MAIL_USER || ""
  }),

  google: Object.freeze({
    clientId: process.env.GOOGLE_CLIENT_ID || "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    redirectUri: process.env.GOOGLE_REDIRECT_URI || ""
  }),

  gcash: Object.freeze({
    accountName: process.env.GCASH_ACCOUNT_NAME || "KitChain",
    number: process.env.GCASH_NUMBER || "",
    qrImage: process.env.GCASH_QR_IMAGE || "servesync-gcash.png"
  })
});
