import { Router } from "express";
import { PurchaseOrder, PurchaseOrderItem, Product, Supplier } from "../../models/index.js";
import { requireManager } from "../../middleware/auth.js";
import { asyncRoute } from "../../middleware/error.js";
import { cancelPurchaseOrder, createPurchaseOrder, receivePurchaseOrder } from "../../services/purchases.js";

const router = Router();

function array(value) {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

function flashError(req, error) {
  req.flash("error_msg", error.message || "The purchase order could not be completed.");
}

router.get("/", ...requireManager, asyncRoute(async (req, res) => {
  const [orders, suppliers, products] = await Promise.all([
    PurchaseOrder.findAll({
      include: [
        { model: Supplier, as: "supplier", attributes: ["id", "name"] },
        {
          model: PurchaseOrderItem,
          as: "items",
          include: [{ model: Product, as: "product", attributes: ["id", "name", "sku"] }]
        }
      ],
      order: [["created_at", "DESC"]],
      limit: 100
    }),
    Supplier.findAll({ where: { status: "active", is_archived: false }, order: [["name", "ASC"]] }),
    Product.findAll({ where: { status: "active", is_archived: false }, order: [["name", "ASC"]] })
  ]);
  res.render("purchases/index", {
    title: "Purchases | KitChain",
    orders: orders.map((order) => order.get({ plain: true })),
    suppliers: suppliers.map((supplier) => supplier.get({ plain: true })),
    products: products.map((product) => product.get({ plain: true }))
  });
}));

router.post("/", ...requireManager, asyncRoute(async (req, res) => {
  try {
    const productIds = array(req.body.productId ?? req.body["productId[]"]);
    const quantities = array(req.body.quantity ?? req.body["quantity[]"]);
    const unitCosts = array(req.body.unitCost ?? req.body["unitCost[]"]);
    const lines = productIds.map((productId, index) => ({
      productId,
      quantity: quantities[index],
      unitCost: unitCosts[index]
    }));
    const order = await createPurchaseOrder({
      supplierId: req.body.supplierId,
      lines,
      createdBy: req.user.id,
      req
    });
    req.flash("success_msg", `Purchase order ${order.reference_number} created.`);
  } catch (error) {
    flashError(req, error);
  }
  return res.redirect("/purchases");
}));

router.post("/:id/receive", ...requireManager, asyncRoute(async (req, res) => {
  try {
    const order = await receivePurchaseOrder({
      purchaseOrderId: req.params.id,
      receivedBy: req.user.id,
      req
    });
    req.flash("success_msg", `Purchase order ${order.reference_number} received; stock updated.`);
  } catch (error) {
    flashError(req, error);
  }
  return res.redirect("/purchases");
}));

router.post("/:id/cancel", ...requireManager, asyncRoute(async (req, res) => {
  try {
    const order = await cancelPurchaseOrder({
      purchaseOrderId: req.params.id,
      cancelledBy: req.user.id,
      req
    });
    req.flash("success_msg", `Purchase order ${order.reference_number} cancelled.`);
  } catch (error) {
    flashError(req, error);
  }
  return res.redirect("/purchases");
}));

export default router;
