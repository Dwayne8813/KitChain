import { Router } from "express";
import * as auth from "../controllers/authController.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../middleware/rateLimit.js";
import { asyncRoute } from "../middleware/error.js";

import posRoutes from "../modules/pos/routes.js";
import reservationRoutes from "../modules/reservations/routes.js";
import storefrontRoutes from "../modules/storefront/routes.js";
import hrRoutes from "../modules/hr/routes.js";
import inventoryRoutes from "../modules/inventory/routes.js";
import auditRoutes from "../modules/audit/routes.js";
import adminRoutes from "../modules/admin/routes.js";
import notificationRoutes from "../modules/notifications/routes.js";
import purchaseRoutes from "../modules/purchases/routes.js";
import masterDataRoutes from "../modules/master-data/routes.js";

const router = Router();
const authLimiter = rateLimit({ prefix: "auth", windowMs: 15 * 60 * 1000, max: 30 });
const loginLimiter = rateLimit({ prefix: "login", windowMs: 15 * 60 * 1000, max: 10 });

router.get("/", asyncRoute(auth.homePage));

router.get("/login", auth.loginPage);
router.post("/login", loginLimiter, asyncRoute(auth.loginUser));
router.get("/register", auth.registerPage);
router.post("/register", authLimiter, asyncRoute(auth.registerUser));
router.get("/verify-email", asyncRoute(auth.verifyEmail));
router.get("/account", requireAuth, auth.accountPage);
router.post("/account/profile", requireAuth, asyncRoute(auth.updateProfile));
router.post("/account/password", requireAuth, asyncRoute(auth.updatePassword));
router.post("/account/verify-email", requireAuth, asyncRoute(auth.resendVerification));
router.get("/forgot-password", auth.forgotPasswordPage);
router.post("/forgot-password", authLimiter, asyncRoute(auth.forgotPassword));
router.get("/reset-password", auth.resetPasswordPage);
router.post("/reset-password", authLimiter, asyncRoute(auth.resetPassword));
router.post("/logout", requireAuth, auth.logoutUser);

router.get("/dashboard", requireAuth, asyncRoute(auth.dashboardPage));

router.use("/pos", posRoutes);
router.use("/reservations", reservationRoutes);
router.use("/hr", hrRoutes);
router.use("/inventory", inventoryRoutes);
router.use("/audit", auditRoutes);
router.use("/admin", adminRoutes);
router.use("/notifications", notificationRoutes);
router.use("/purchases", purchaseRoutes);
router.use("/master-data", masterDataRoutes);
router.use("/", storefrontRoutes);

export default router;
