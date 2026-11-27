import bcrypt from "bcryptjs";
import "../models/index.js";
import { config } from "../config/env.js";
import { sequelize } from "../models/db.js";
import { User } from "../models/user.js";
import { Category } from "../models/catalog.js";
import { DiningTable } from "../models/customers.js";
import { StorefrontSetting } from "../models/system.js";
import { promptNewPassword } from "../utils/cli.js";

const CATEGORIES = ["Main Dishes", "Appetizers", "Desserts", "Beverages", "Sides"];
const TABLES = ["T01", "T02", "T03", "T04", "T05", "T06"];

async function run() {
  const adminEmail = config.admin.email.toLowerCase();
  const existing = await User.findOne({ where: { email: adminEmail } });
  if (!existing) {
    const password = await promptNewPassword();
    await User.create({
      full_name: config.admin.name,
      email: adminEmail,
      password_hash: await bcrypt.hash(password, 12),
      role: "admin",
      status: "active",
      email_verified_at: new Date()
    });
    console.log(`Created admin: ${adminEmail}`);
  } else {
    console.log(`Admin already exists: ${adminEmail}`);
  }

  for (const name of CATEGORIES) {
    await Category.findOrCreate({ where: { name }, defaults: { status: "active" } });
  }

  for (const table_number of TABLES) {
    await DiningTable.findOrCreate({ where: { table_number }, defaults: { capacity: 4, status: "available" } });
  }

  await StorefrontSetting.findOrCreate({ where: { id: 1 } });

  console.log("Seed complete.");
}

try {
  await run();
} catch (error) {
  console.error("Seed failed:", error);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
