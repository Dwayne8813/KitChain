import { config } from "../config/env.js";

export function safeReturnTo(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return null;
  }
  try {
    const appOrigin = new URL(config.appUrl).origin;
    const url = new URL(value, config.appUrl);
    if (url.origin !== appOrigin) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}
