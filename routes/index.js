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

const router = Router();
const authLimiter = rateLimit({ prefix: "auth", windowMs: 15 * 60 * 1000, max: 30 });

router.get("/", auth.homePage);

router.get("/login", auth.loginPage);
router.post("/login", authLimiter, asyncRoute(auth.loginUser));
router.get("/register", auth.registerPage);
router.post("/register", authLimiter, asyncRoute(auth.registerUser));
router.get("/verify-email", asyncRoute(auth.verifyEmail));
router.get("/forgot-password", auth.forgotPasswordPage);
router.post("/forgot-password", authLimiter, asyncRoute(auth.forgotPassword));
router.get("/reset-password", auth.resetPasswordPage);
router.post("/reset-password", authLimiter, asyncRoute(auth.resetPassword));
router.post("/logout", requireAuth, auth.logoutUser);

router.get("/dashboard", requireAuth, auth.dashboardPage);

router.use("/pos", posRoutes);
router.use("/reservations", reservationRoutes);
router.use("/hr", hrRoutes);
router.use("/inventory", inventoryRoutes);
router.use("/audit", auditRoutes);
router.use("/admin", adminRoutes);
router.use("/notifications", notificationRoutes);
router.use("/", storefrontRoutes);

export default router;
