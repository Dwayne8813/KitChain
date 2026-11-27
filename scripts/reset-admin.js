import bcrypt from "bcryptjs";
import "../models/index.js";
import { config } from "../config/env.js";
import { sequelize } from "../models/db.js";
import { User } from "../models/user.js";
import { promptNewPassword } from "../utils/cli.js";

async function resetAdmin() {
  const email = config.admin.email.toLowerCase();
  const existing = await User.findOne({ where: { email } });

  if (existing && existing.role !== "admin") {
    throw new Error(`The configured admin email belongs to a ${existing.role} account; refusing to promote it.`);
  }

  const password_hash = await bcrypt.hash(await promptNewPassword(), 12);
  if (existing) {
    await existing.update({ password_hash, status: "active" });
    console.log(`Reset admin login for ${email}.`);
    return;
  }

  await User.create({
    full_name: config.admin.name,
    email,
    password_hash,
    role: "admin",
    status: "active",
    email_verified_at: new Date()
  });
  console.log(`Created admin login for ${email}.`);
}

try {
  await resetAdmin();
} catch (error) {
  console.error("Admin reset failed:", error);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
