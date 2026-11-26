import nodemailer from "nodemailer";
import { config } from "../config/env.js";

let transporter = null;

function getTransporter() {
  if (!config.mail.user || !config.mail.password) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.secure,
      auth: { user: config.mail.user, pass: config.mail.password },
      connectionTimeout: 10000,
      greetingTimeout: 10000
    });
  }
  return transporter;
}

export async function sendMail({ to, subject, text, html }) {
  const mailer = getTransporter();
  if (!mailer || !to) return false;
  try {
    await mailer.sendMail({
      from: `"${config.mail.fromName}" <${config.mail.fromAddress || config.mail.user}>`,
      to,
      subject,
      text,
      html
    });
    return true;
  } catch (error) {
    console.error("[mail] Failed to send email:", error.message);
    return false;
  }
}
