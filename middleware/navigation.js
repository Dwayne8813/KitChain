import { getSidebarGroups } from "../config/navigation.js";

export function loadNavigation(req, res, next) {
  res.locals.activePath = req.path;
  res.locals.sidebarGroups = getSidebarGroups(res.locals.currentUser?.role, req.path);
  return next();
}
