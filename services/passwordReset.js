import { PasswordReset, sequelize } from "../models/index.js";
import { config } from "../config/env.js";
import { generateToken } from "../utils/tokens.js";
import { sendMail } from "../utils/mailer.js";

export async function sendPasswordResetLink(user, handledBy = null) {
  const { raw, hash } = generateToken();
  await sequelize.transaction(async (transaction) => {
    await PasswordReset.update(
      { status: "rejected" },
      { where: { user_id: user.id, status: "pending" }, transaction }
    );
    await PasswordReset.create(
      {
        user_id: user.id,
        reset_method: "email",
        otp_hash: hash,
        expires_at: new Date(Date.now() + 10 * 60 * 1000),
        status: "pending",
        handled_by: handledBy
      },
      { transaction }
    );
  });

  return sendMail({
    to: user.email,
    subject: "KitChain password reset link",
    text: `Reset your password: ${config.appUrl}/reset-password?token=${encodeURIComponent(raw)}\nThis link expires in 10 minutes.`
  });
}
