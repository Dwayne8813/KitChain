import "dotenv/config";

const isProduction = process.env.NODE_ENV === "production";
const sessionSecret = process.env.SESSION_SECRET || (isProduction ? "" : "kitchain-development-secret-change-me");

if (!sessionSecret) {
  throw new Error("SESSION_SECRET must be configured in production.");
}

export const config = Object.freeze({
  nodeEnv: process.env.NODE_ENV || "development",
  isProduction,
  port: Number(process.env.PORT || 3000),
  appUrl: process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`,

  db: Object.freeze({
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3307),
    name: process.env.DB_NAME || "KitChain",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || ""
  }),

  sessionSecret,

  admin: Object.freeze({
    email: process.env.ADMIN_EMAIL || "admin@kitchain.local",
    password: process.env.ADMIN_PASSWORD || "change-this-password",
    name: process.env.ADMIN_NAME || "Administrator"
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
