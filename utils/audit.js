import { AuditLog } from "../models/index.js";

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
    // Lets the action-audit middleware know this request already produced a
    // semantic log entry, so it does not add a duplicate fallback entry.
    if (req) req.auditRecorded = true;
  } catch (error) {
    if (transaction) throw error;
    console.error("[audit] Failed to write audit log:", error.message);
  }
}

// The notifications feature was removed; this stays as a no-op so existing callers remain safe.
export async function notifyUser() {}
