import { AuditLog, Notification } from "../models/index.js";

export async function writeAudit({ req, userId, action, entityType = null, entityId = null, details = null, transaction = null }) {
  try {
    await AuditLog.create({
      user_id: userId ?? req?.user?.id ?? req?.session?.userId ?? null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      details,
      ip_address: req?.ip || null
    }, transaction ? { transaction } : undefined);
  } catch (error) {
    if (transaction) throw error;
    console.error("[audit] Failed to write audit log:", error.message);
  }
}

export async function notifyUser(userId, title, message, link = null, transaction = null) {
  try {
    await Notification.create({ user_id: userId, title, message, link }, transaction ? { transaction } : undefined);
  } catch (error) {
    if (transaction) throw error;
    console.error("[notify] Failed to create notification:", error.message);
  }
}
