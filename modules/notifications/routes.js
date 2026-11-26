import { Router } from "express";
import { Notification } from "../../models/index.js";
import { requireAuth } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";

const router = Router();
router.use((req, res, next) => {
  res.locals.moduleLabel = "Notifications";
  next();
});

function parsePositiveId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

router.get(
  "/",
  requireAuth,
  asyncRoute(async (req, res) => {
    const [notifications, unreadCount] = await Promise.all([
      Notification.findAll({
        where: { user_id: req.user.id },
        order: [["id", "DESC"]],
        limit: 100
      }),
      Notification.count({ where: { user_id: req.user.id, is_read: false } })
    ]);

    res.render("notifications/index", {
      title: "Notifications | KitChain",
      notifications: notifications.map((item) => item.get({ plain: true })),
      unreadCount
    });
  })
);

router.post(
  "/:id/read",
  requireAuth,
  asyncRoute(async (req, res) => {
    const id = parsePositiveId(req.params.id);
    const notification = id ? await Notification.findOne({ where: { id, user_id: req.user.id } }) : null;
    if (notification && !notification.is_read) {
      notification.is_read = true;
      await notification.save();
      req.flash("success_msg", "Notification marked as read.");
    }
    return res.redirect("/notifications");
  })
);

router.post(
  "/read-all",
  requireAuth,
  asyncRoute(async (req, res) => {
    await Notification.update({ is_read: true }, { where: { user_id: req.user.id, is_read: false } });
    req.flash("success_msg", "All notifications marked as read.");
    return res.redirect("/notifications");
  })
);

export default router;
