import bcrypt from "bcryptjs";
import { Op } from "sequelize";
import { User, PasswordReset, Product, Category } from "../models/index.js";
import { config } from "../config/env.js";
import { generateToken, hashToken } from "../utils/tokens.js";
import { sendMail } from "../utils/mailer.js";
import { writeAudit } from "../utils/audit.js";
import { getDashboardData } from "../services/dashboard.js";
import { clearLoginFailures, isLoginLocked, recordLoginFailure } from "../services/loginAttempts.js";
import { safeReturnTo } from "../utils/urls.js";
import { getStorefrontSettings } from "../models/system.js";
import { sendPasswordResetLink } from "../services/passwordReset.js";

export async function homePage(_req, res) {
  const storeSettings = await getStorefrontSettings();
  const featuredIds = [...new Set(storeSettings.featured_product_ids.map(Number).filter(Number.isSafeInteger))].slice(0, 4);
  const hiddenIds = storeSettings.hidden_product_ids.map(Number).filter(Number.isSafeInteger);
  const featuredProducts = featuredIds.length
    ? await Product.findAll({
        where: {
          id: { [Op.in]: featuredIds, ...(hiddenIds.length ? { [Op.notIn]: hiddenIds } : {}) },
          status: "active",
          availability: true,
          is_archived: false,
          stock: { [Op.gt]: 0 }
        },
        include: [{ model: Category, as: "category", where: { status: "active", is_archived: false }, required: true }]
      })
    : [];
  const productById = new Map(featuredProducts.map((product) => [product.id, product.get({ plain: true })]));
  res.render("home", {
    title: "KitChain | Home",
    storeSettings,
    featuredProducts: featuredIds.map((id) => productById.get(id)).filter(Boolean)
  });
}

export function loginPage(req, res) {
  if (req.session.userId) return res.redirect("/dashboard");
  return res.render("login", { title: "Log in | KitChain" });
}

export async function loginUser(req, res) {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  if (await isLoginLocked(email)) {
    req.flash("error_msg", "Too many unsuccessful attempts. Please try again in 15 minutes.");
    return res.redirect("/login");
  }
  const user = email.includes("@")
    ? await User.findOne({ where: { email: { [Op.eq]: email } } })
    : await User.findOne({ where: { username: email } });

  const valid = user && user.status === "active" && (await bcrypt.compare(password, user.password_hash));
  if (!valid) {
    await recordLoginFailure(email);
    req.flash("error_msg", "Invalid email or password.");
    return res.redirect("/login");
  }
  await clearLoginFailures(email);
  const returnTo = safeReturnTo(req.session.returnTo);

  return new Promise((resolve, reject) => {
    req.session.regenerate(async (error) => {
      if (error) return reject(error);
      req.session.userId = user.id;
      req.session.role = user.role;
      await writeAudit({ req, userId: user.id, action: "LOGIN_SUCCESS", entityType: "User", entityId: user.id });
      req.flash("success_msg", `Welcome back, ${user.full_name}.`);
      resolve(res.redirect(safeReturnTo(returnTo) || "/dashboard"));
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
  const passwordConfirmation = String(req.body.password_confirmation || "");

  if (!full_name || !email || password.length < 12) {
    req.flash("error_msg", "Please provide your name, email, and a password of at least 12 characters.");
    return res.redirect("/register");
  }
  if (password !== passwordConfirmation) {
    req.flash("error_msg", "The password confirmation does not match.");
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

export async function resendVerification(req, res) {
  const user = req.user;
  if (user.email_verified_at) {
    req.flash("success_msg", "Your email is already verified.");
    return res.redirect("/account");
  }
  const sentAt = user.email_verification_sent_at ? new Date(user.email_verification_sent_at).getTime() : 0;
  if (Date.now() - sentAt < 60_000) {
    req.flash("error_msg", "Please wait 60 seconds between verification emails.");
    return res.redirect("/account");
  }

  const { raw, hash } = generateToken();
  user.email_verification_token_hash = hash;
  user.email_verification_expires_at = new Date(Date.now() + 24 * 60 * 60 * 1000);
  user.email_verification_sent_at = new Date();
  await user.save();
  const sent = await sendMail({
    to: user.email,
    subject: "Verify your KitChain account",
    text: `Verify your email: ${config.appUrl}/verify-email?token=${encodeURIComponent(raw)}`
  });
  req.flash(sent ? "success_msg" : "error_msg", sent
    ? "A new verification link has been sent."
    : "We could not send the verification email. Please try again later.");
  return res.redirect("/account");
}

export function accountPage(req, res) {
  return res.render("account", { title: "My account | KitChain", user: req.user });
}

export async function updateProfile(req, res) {
  const fullName = String(req.body.full_name || "").trim();
  const phone = String(req.body.phone || "").trim();
  if (!fullName || fullName.length > 150 || phone.length > 30) {
    req.flash("error_msg", "Enter a valid name and phone number.");
    return res.redirect("/account");
  }
  const previous = { full_name: req.user.full_name, phone: req.user.phone };
  await req.user.update({ full_name: fullName, phone: phone || null });
  await writeAudit({
    req,
    userId: req.user.id,
    action: "PROFILE_UPDATED",
    entityType: "User",
    entityId: req.user.id,
    details: { before: previous, after: { full_name: fullName, phone: phone || null } }
  });
  req.flash("success_msg", "Your profile has been updated.");
  return res.redirect("/account");
}

export async function updatePassword(req, res) {
  const currentPassword = String(req.body.current_password || "");
  const password = String(req.body.password || "");
  const confirmation = String(req.body.password_confirmation || "");
  if (!(await bcrypt.compare(currentPassword, req.user.password_hash))) {
    req.flash("error_msg", "Your current password is incorrect.");
    return res.redirect("/account");
  }
  if (password.length < 12 || password !== confirmation) {
    req.flash("error_msg", "The new password must be at least 12 characters and both entries must match.");
    return res.redirect("/account");
  }
  await req.user.update({ password_hash: await bcrypt.hash(password, 12) });
  await writeAudit({
    req,
    userId: req.user.id,
    action: "PASSWORD_CHANGED",
    entityType: "User",
    entityId: req.user.id
  });
  req.flash("success_msg", "Your password has been changed.");
  return res.redirect("/account");
}

export function forgotPasswordPage(req, res) {
  return res.render("forgot-password", { title: "Reset password | KitChain" });
}

export async function forgotPassword(req, res) {
  const email = String(req.body.email || "").trim().toLowerCase();
  const user = await User.findOne({ where: { email } });
  if (user) {
    await sendPasswordResetLink(user);
  }
  req.flash("success_msg", "If that email exists, a reset link has been sent.");
  return res.redirect("/reset-password");
}

export function resetPasswordPage(req, res) {
  const token = String(req.query.token || "");
  return res.render("reset-password", { title: "Set new password | KitChain", token });
}

export async function resetPassword(req, res) {
  const token = String(req.body.token || "");
  const password = String(req.body.password || "");
  const request = token
    ? await PasswordReset.findOne({ where: { otp_hash: hashToken(token), status: "pending" } })
    : null;
  const user = request ? await User.findByPk(request.user_id) : null;

  const valid =
    user &&
    request &&
    request.expires_at &&
    request.expires_at > new Date() &&
    request.attempts < 5 &&
    /^[a-f0-9]{64}$/i.test(token);

  if (!valid || password.length < 12) {
    if (request) {
      request.attempts += 1;
      await request.save();
    }
    req.flash("error_msg", "The reset link is invalid or expired, or the password is too short.");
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

export async function dashboardPage(req, res) {
  if (req.user.role === "customer") return res.redirect("/orders");
  const dashboard = await getDashboardData();
  return res.render("dashboard", { title: "Dashboard | KitChain", dashboard });
}
