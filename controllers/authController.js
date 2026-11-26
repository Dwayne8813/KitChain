import bcrypt from "bcryptjs";
import { Op } from "sequelize";
import { User, PasswordReset } from "../models/index.js";
import { config } from "../config/env.js";
import { generateOtp, generateToken, hashToken } from "../utils/tokens.js";
import { sendMail } from "../utils/mailer.js";
import { writeAudit } from "../utils/audit.js";

export function homePage(_req, res) {
  res.render("home", { title: "KitChain | Home" });
}

export function loginPage(req, res) {
  if (req.session.userId) return res.redirect("/dashboard");
  return res.render("login", { title: "Log in | KitChain" });
}

export async function loginUser(req, res) {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const user = email.includes("@")
    ? await User.findOne({ where: { email: { [Op.eq]: email } } })
    : await User.findOne({ where: { username: email } });

  const valid = user && user.status === "active" && (await bcrypt.compare(password, user.password_hash));
  if (!valid) {
    req.flash("error_msg", "Invalid email or password.");
    return res.redirect("/login");
  }

  return new Promise((resolve, reject) => {
    req.session.regenerate(async (error) => {
      if (error) return reject(error);
      req.session.userId = user.id;
      req.session.role = user.role;
      await writeAudit({ req, userId: user.id, action: "LOGIN_SUCCESS", entityType: "User", entityId: user.id });
      const returnTo = req.session.returnTo;
      delete req.session.returnTo;
      req.flash("success_msg", `Welcome back, ${user.full_name}.`);
      resolve(res.redirect(returnTo && returnTo.startsWith("/") ? returnTo : "/dashboard"));
    });
  });
}

export function registerPage(req, res) {
  if (req.session.userId) return res.redirect("/dashboard");
  return res.render("register", { title: "Register | KitChain" });
}

export async function registerUser(req, res) {
  const full_name = String(req.body.full_name || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const phone = String(req.body.phone || "").trim() || null;
  const password = String(req.body.password || "");

  if (!full_name || !email || password.length < 12) {
    req.flash("error_msg", "Please provide your name, email, and a password of at least 12 characters.");
    return res.redirect("/register");
  }
  if (await User.findOne({ where: { email } })) {
    req.flash("error_msg", "An account with that email already exists.");
    return res.redirect("/register");
  }

  const { raw, hash } = generateToken();
  const user = await User.create({
    full_name,
    email,
    phone,
    password_hash: await bcrypt.hash(password, 12),
    role: "customer",
    email_verification_token_hash: hash,
    email_verification_expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    email_verification_sent_at: new Date()
  });

  await sendMail({
    to: email,
    subject: "Verify your KitChain account",
    text: `Verify your email: ${config.appUrl}/verify-email?token=${raw}`
  });

  await writeAudit({ req, userId: user.id, action: "USER_REGISTERED", entityType: "User", entityId: user.id });

  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) return reject(error);
      req.session.userId = user.id;
      req.session.role = user.role;
      req.flash("success_msg", "Account created. Check your email to verify your address.");
      resolve(res.redirect("/dashboard"));
    });
  });
}

export async function verifyEmail(req, res) {
  const token = String(req.query.token || "");
  if (!token) {
    req.flash("error_msg", "Invalid verification link.");
    return res.redirect("/dashboard");
  }
  const user = await User.findOne({ where: { email_verification_token_hash: hashToken(token) } });
  if (!user || (user.email_verification_expires_at && user.email_verification_expires_at < new Date())) {
    req.flash("error_msg", "That verification link is invalid or has expired.");
    return res.redirect("/dashboard");
  }
  user.email_verified_at = new Date();
  user.email_verification_token_hash = null;
  user.email_verification_expires_at = null;
  await user.save();
  req.flash("success_msg", "Email verified.");
  return res.redirect("/dashboard");
}

export function forgotPasswordPage(req, res) {
  return res.render("forgot-password", { title: "Reset password | KitChain" });
}

export async function forgotPassword(req, res) {
  const email = String(req.body.email || "").trim().toLowerCase();
  const user = await User.findOne({ where: { email } });
  if (user) {
    const otp = generateOtp();
    await PasswordReset.create({
      user_id: user.id,
      reset_method: "email",
      otp_hash: await bcrypt.hash(otp, 10),
      expires_at: new Date(Date.now() + 10 * 60 * 1000),
      status: "pending"
    });
    await sendMail({
      to: email,
      subject: "KitChain password reset code",
      text: `Your password reset code is ${otp}. It expires in 10 minutes.`
    });
  }
  req.flash("success_msg", "If that email exists, a reset code has been sent.");
  return res.redirect("/reset-password");
}

export function resetPasswordPage(req, res) {
  return res.render("reset-password", { title: "Set new password | KitChain" });
}

export async function resetPassword(req, res) {
  const email = String(req.body.email || "").trim().toLowerCase();
  const code = String(req.body.code || "").trim();
  const password = String(req.body.password || "");
  const user = await User.findOne({ where: { email } });

  const request = user
    ? await PasswordReset.findOne({
        where: { user_id: user.id, status: "pending" },
        order: [["id", "DESC"]]
      })
    : null;

  const valid =
    request &&
    request.expires_at &&
    request.expires_at > new Date() &&
    request.attempts < 5 &&
    /^\d{6}$/.test(code) &&
    (await bcrypt.compare(code, request.otp_hash || ""));

  if (!valid || password.length < 12) {
    if (request) {
      request.attempts += 1;
      await request.save();
    }
    req.flash("error_msg", "The code is invalid or expired, or the password is too short.");
    return res.redirect("/reset-password");
  }

  user.password_hash = await bcrypt.hash(password, 12);
  await user.save();
  request.status = "completed";
  request.verified_at = new Date();
  await request.save();
  await writeAudit({ req, userId: user.id, action: "PASSWORD_RESET_COMPLETED", entityType: "User", entityId: user.id });
  req.flash("success_msg", "Password updated. Please log in.");
  return res.redirect("/login");
}

export function logoutUser(req, res) {
  req.session.destroy(() => res.redirect("/"));
}

export function dashboardPage(req, res) {
  return res.render("dashboard", { title: "Dashboard | KitChain" });
}
