import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sequelize } from "../models/db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../migrations");

function splitStatements(sql) {
  return sql
    .split(";")
    .map((statement) => statement.replace(/^\s*--.*$/gm, "").trim())
    .filter(Boolean);
}

async function ensureDatabase() {
  // The app user is intentionally scoped to the KitChain database only.
  // Database creation is an administrator task (phpMyAdmin), so just verify
  // that the configured database is reachable before applying migrations.
  await sequelize.query("SELECT 1;");
}

async function run() {
  await ensureDatabase();

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS \`schema_migrations\` (
      \`filename\` VARCHAR(255) NOT NULL,
      \`applied_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`filename\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  const files = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort();
  const [appliedRows] = await sequelize.query("SELECT `filename` FROM `schema_migrations`;");
  const applied = new Set(appliedRows.map((row) => row.filename));

  for (const filename of files) {
    if (applied.has(filename)) {
      console.log(`skip  ${filename} (already applied)`);
      continue;
    }
    const sql = await readFile(path.join(migrationsDir, filename), "utf8");
    const statements = splitStatements(sql);
    console.log(`apply ${filename} (${statements.length} statements)`);
    for (const statement of statements) {
      await sequelize.query(statement);
    }
    await sequelize.query("INSERT INTO `schema_migrations` (`filename`) VALUES (:filename);", {
      replacements: { filename }
    });
  }

  console.log("Migrations complete.");
}

try {
  await run();
} catch (error) {
  console.error("Migration failed:", error);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
