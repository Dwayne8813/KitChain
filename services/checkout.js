import { sequelize, Order, OrderItem, Payment, Customer, Product } from "../models/index.js";
import { applyStockMovement } from "./stock.js";
import { writeAudit, notifyUser } from "../utils/audit.js";

const PAYMENT_METHODS = new Set(["cash", "card", "digital", "gcash", "cash_on_delivery"]);

function money(value) {
  return Number(value || 0).toFixed(2);
}

export async function createOrder({
  items,
  customerId = null,
  cashierId = null,
  channel = "pos",
  orderType = "dine_in",
  tableId = null,
  paymentMethod = "cash",
  taxRate = 0,
  discount = 0,
  notes = null,
  deliveryAddress = null,
  contactNumber = null,
  termsAccepted = false,
  initialStatus = null,
  performedBy = null,
  req = null
}) {
  if (!Array.isArray(items) || items.length === 0) throw new Error("An order must contain at least one item.");
  if (!PAYMENT_METHODS.has(paymentMethod)) throw new Error("Unsupported payment method.");

  return sequelize.transaction(async (transaction) => {
    const lines = [];
    let subtotal = 0;

    for (const raw of items) {
      const productId = Number(raw.productId ?? raw.product_id);
      const quantity = Number(raw.quantity);
      if (!Number.isInteger(productId) || !Number.isFinite(quantity) || quantity <= 0) {
        throw new Error("Invalid order item.");
      }
      const product = await Product.findByPk(productId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!product || product.status !== "active" || !product.availability) {
        throw new Error(`Product ${productId} is not available.`);
      }
      const unitPrice = Number(product.price);
      const lineTotal = unitPrice * quantity;
      subtotal += lineTotal;
      lines.push({ product, productId, quantity, unitPrice, lineTotal });
    }

    const tax = subtotal * Number(taxRate || 0);
    const total = subtotal + tax - Number(discount || 0);
    if (total < 0) throw new Error("Discount exceeds order total.");

    const orderNumber = `${channel.toUpperCase()}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const order = await Order.create(
      {
        order_number: orderNumber,
        customer_id: customerId,
        cashier_id: cashierId,
        channel,
        order_type: orderType,
        table_id: tableId,
        subtotal: money(subtotal),
        tax: money(tax),
        discount: money(discount),
        total_amount: money(total),
        status: initialStatus || (channel === "pos" ? "completed" : "pending"),
        terms_accepted_at: termsAccepted ? new Date() : null,
        delivery_address: deliveryAddress,
        contact_number: contactNumber,
        notes
      },
      { transaction }
    );

    for (const line of lines) {
      await OrderItem.create(
        {
          order_id: order.id,
          product_id: line.productId,
          product_name: line.product.name,
          unit_price: money(line.unitPrice),
          quantity: String(line.quantity),
          subtotal: money(line.lineTotal)
        },
        { transaction }
      );
      await applyStockMovement({
        productId: line.productId,
        movementType: "sale",
        quantity: -line.quantity,
        unitCost: line.product.cost,
        referenceType: "Order",
        referenceId: order.id,
        performedBy,
        transaction
      });
    }

    const payment = await Payment.create(
      {
        order_id: order.id,
        method: paymentMethod,
        amount: money(total),
        status: paymentMethod === "gcash" ? "pending" : "verified"
      },
      { transaction }
    );

    await writeAudit({
      req,
      userId: performedBy,
      action: "ORDER_CREATED",
      entityType: "Order",
      entityId: order.id,
      details: { channel, order_number: orderNumber, total: money(total) }
    });

    if (customerId) {
      const customer = await Customer.findByPk(customerId, { transaction });
      if (customer?.user_id) {
        await notifyUser(customer.user_id, "Order received", `Your order ${orderNumber} was received.`, `/orders/${order.id}`);
      }
    }

    return { order, payment };
  });
}

export async function findOrCreateCustomer({ name, phone, email = null, userId = null }) {
  const normalizedPhone = String(phone || "").trim();
  if (!normalizedPhone) throw new Error("A phone number is required.");
  const [customer] = await Customer.findOrCreate({
    where: { phone: normalizedPhone },
    defaults: { name: name || "Walk-in", email, user_id: userId }
  });
  return customer;
}
