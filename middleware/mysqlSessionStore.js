import session from "express-session";
import { QueryTypes } from "sequelize";
import { sequelize } from "../models/db.js";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function expiryFor(sessionData) {
  const expires = sessionData?.cookie?.expires;
  const date = expires ? new Date(expires) : new Date(Date.now() + SESSION_TTL_MS);
  if (Number.isNaN(date.getTime())) throw new Error("Session expiry is invalid.");
  return date.toISOString().slice(0, 19).replace("T", " ");
}

export class MySQLSessionStore extends session.Store {
  constructor() {
    super();
    this.pruneTimer = setInterval(() => {
      sequelize.query("DELETE FROM `sessions` WHERE `expires` <= UTC_TIMESTAMP()")
        .catch((error) => console.error("[session] Expired-session cleanup failed:", error.message));
    }, 15 * 60 * 1000);
    this.pruneTimer.unref?.();
  }

  get(sid, callback) {
    sequelize.query(
      "SELECT `data` FROM `sessions` WHERE `sid` = :sid AND `expires` > UTC_TIMESTAMP() LIMIT 1",
      { replacements: { sid }, type: QueryTypes.SELECT }
    ).then((rows) => {
      if (!rows.length) return callback(null, null);
      return callback(null, JSON.parse(rows[0].data));
    }).catch(callback);
  }

  set(sid, sessionData, callback) {
    let data;
    let expires;
    try {
      data = JSON.stringify(sessionData);
      expires = expiryFor(sessionData);
    } catch (error) {
      if (callback) callback(error);
      return;
    }

    sequelize.query(
      `INSERT INTO \`sessions\` (\`sid\`, \`expires\`, \`data\`)
       VALUES (:sid, :expires, :data)
       ON DUPLICATE KEY UPDATE \`expires\` = VALUES(\`expires\`), \`data\` = VALUES(\`data\`)`,
      { replacements: { sid, expires, data } }
    ).then(() => callback?.(null)).catch((error) => callback?.(error));
  }

  touch(sid, sessionData, callback) {
    this.set(sid, sessionData, callback);
  }

  destroy(sid, callback) {
    sequelize.query("DELETE FROM `sessions` WHERE `sid` = :sid", { replacements: { sid } })
      .then(() => callback?.(null))
      .catch((error) => callback?.(error));
  }

  clear(callback) {
    sequelize.query("DELETE FROM `sessions`")
      .then(() => callback?.(null))
      .catch((error) => callback?.(error));
  }

  length(callback) {
    sequelize.query("SELECT COUNT(*) AS `count` FROM `sessions` WHERE `expires` > UTC_TIMESTAMP()", {
      type: QueryTypes.SELECT
    }).then((rows) => callback(null, Number(rows[0].count))).catch(callback);
  }

  all(callback) {
    sequelize.query("SELECT `data` FROM `sessions` WHERE `expires` > UTC_TIMESTAMP()", {
      type: QueryTypes.SELECT
    }).then((rows) => callback(null, rows.map((row) => JSON.parse(row.data)))).catch(callback);
  }

  close() {
    clearInterval(this.pruneTimer);
  }
}
