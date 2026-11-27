import { createHash } from "node:crypto";
import { QueryTypes } from "sequelize";
import { sequelize } from "../models/db.js";

const MAX_FAILURES = 5;

function accountKey(identity) {
  return createHash("sha256").update(String(identity).trim().toLowerCase()).digest("hex");
}

export async function isLoginLocked(identity) {
  if (!identity) return false;
  const rows = await sequelize.query(
    "SELECT `locked_until` FROM `login_attempts` WHERE `attempt_key` = :key AND `locked_until` > UTC_TIMESTAMP() LIMIT 1",
    { replacements: { key: accountKey(identity) }, type: QueryTypes.SELECT }
  );
  return rows.length > 0;
}

export async function recordLoginFailure(identity) {
  const key = accountKey(identity);
  await sequelize.query(
    `INSERT INTO \`login_attempts\` (\`attempt_key\`, \`attempts\`, \`window_started_at\`, \`locked_until\`)
     VALUES (:key, 1, UTC_TIMESTAMP(), NULL)
     ON DUPLICATE KEY UPDATE
       \`attempts\` = IF(\`window_started_at\` <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 15 MINUTE), 1, \`attempts\` + 1),
       \`locked_until\` = IF(\`window_started_at\` <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 15 MINUTE), NULL, \`locked_until\`),
       \`window_started_at\` = IF(\`window_started_at\` <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 15 MINUTE), UTC_TIMESTAMP(), \`window_started_at\`)`,
    { replacements: { key } }
  );
  await sequelize.query(
    `UPDATE \`login_attempts\`
     SET \`locked_until\` = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE)
     WHERE \`attempt_key\` = :key AND \`attempts\` >= :maxFailures AND \`locked_until\` IS NULL`,
    { replacements: { key, maxFailures: MAX_FAILURES } }
  );
}

export async function clearLoginFailures(identity) {
  if (!identity) return;
  await sequelize.query("DELETE FROM `login_attempts` WHERE `attempt_key` = :key", {
    replacements: { key: accountKey(identity) }
  });
}
