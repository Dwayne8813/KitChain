import { randomBytes } from "node:crypto";
import { sequelize, Category, Order, OrderItem, Payment, Customer, Product } from "../models/index.js";
import { applyStockMovement } from "./stock.js";
import { writeAudit, notifyUser } from "../utils/audit.js";
import { config } from "../config/env.js";

const PAYMENT_METHODS = new Set(["cash", "card", "digital", "gcash", "cash_on_delivery"]);

function toCents(value, label) {
  const raw = String(value ?? "").trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) throw new Error(`${label} must be a non-negative amount with at most two decimal places.`);
  return BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0") || "0");
}

function centsToMoney(cents) {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

function toTaxBasisPoints(value) {
  const match = /^(0|1)(?:\.(\d{1,4}))?$/.exec(String(value ?? "").trim());
  if (!match || (match[1] === "1" && /[1-9]/.test(match[2] || ""))) {
    throw new Error("Tax rate must be between 0 and 1, with at most four decimal places.");
  }
  return Number(`${match[1]}${(match[2] || "").padEnd(4, "0")}`);
}

function normalizeLines(items) {
  const quantities = new Map();
  for (const raw of items) {
    const productId = Number(raw.productId ?? raw.product_id);
    const quantity = Number(raw.quantity);
    if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new Error("Invalid order item.");
    }
    const total = (quantities.get(productId) || 0) + quantity;
    if (!Number.isSafeInteger(total)) throw new Error("Product quantity is too large.");
    quantities.set(productId, total);
  }
  return [...quantities.entries()]
    .sort(([left], [right]) => left - right)
    .map(([productId, quantity]) => ({ productId, quantity }));
}

export function calculateOrderTotals(
  lines,
  {
    taxRate = config.pos.taxRate,
    discountType = "amount",
    discountValue = "0",
    deliveryFee = "0",
    serviceCharge = "0"
  } = {}
) {
  let subtotalCents = 0n;
  for (const line of lines) {
    const quantity = BigInt(line.quantity);
    subtotalCents += toCents(line.unitPrice ?? line.price, "Unit price") * quantity;
  }

  const taxBasisPoints = toTaxBasisPoints(taxRate);
  let discountCents;
  if (discountType === "percent") {
    const percentageBasisPoints = Number(toCents(discountValue, "Discount percentage"));
    if (percentageBasisPoints > 10000) throw new Error("Discount percentage must not exceed 100%.");
    discountCents = (subtotalCents * BigInt(percentageBasisPoints) + 5000n) / 10000n;
  } else if (discountType === "amount") {
    discountCents = toCents(discountValue, "Discount");
  } else {
    throw new Error("Unsupported discount type.");
  }
  if (discountCents > subtotalCents) throw new Error("Discount exceeds subtotal.");

  const taxableCents = subtotalCents - discountCents;
  const taxCents = (taxableCents * BigInt(taxBasisPoints) + 5000n) / 10000n;
  const deliveryFeeCents = toCents(deliveryFee, "Delivery fee");
  const serviceChargeCents = toCents(serviceCharge, "Service charge");
  const totalCents = taxableCents + taxCents + deliveryFeeCents + serviceChargeCents;
  return {
    subtotal: centsToMoney(subtotalCents),
    tax: centsToMoney(taxCents),
    taxRate: `${Math.floor(taxBasisPoints / 10000)}.${String(taxBasisPoints % 10000).padStart(4, "0")}`,
    discount: centsToMoney(discountCents),
    deliveryFee: centsToMoney(deliveryFeeCents),
    serviceCharge: centsToMoney(serviceChargeCents),
    total: centsToMoney(totalCents),
    totalCents
  };
}

export async function createOrder({
  items,
  customerId = null,
  cashierId = null,
  channel = "pos",
  orderType = "dine_in",
  tableId = null,
  paymentMethod = "cash",
  taxRate = config.pos.taxRate,
  discount = "0",
  discountType = "amount",
  deliveryFee = "0",
  serviceCharge = "0",
  cashTendered = null,
  requireCashTendered = false,
  notes = null,
  deliveryAddress = null,
  contactNumber = null,
  termsAccepted = false,
  initialStatus = null,
  performedBy = null,
  req = null,
  existingTransaction = null,
  requireActiveCategory = false
}) {
  if (!Array.isArray(items) || items.length === 0) throw new Error("An order must contain at least one item.");
  if (!PAYMENT_METHODS.has(paymentMethod)) throw new Error("Unsupported payment method.");
  const normalizedItems = normalizeLines(items);

  const execute = async (transaction) => {
    const lines = [];
    for (const { productId, quantity } of normalizedItems) {
      const product = await Product.findByPk(productId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
        ...(requireActiveCategory
          ? {
              where: { is_archived: false },
              include: [{
                model: Category,
                as: "category",
                where: { status: "active", is_archived: false },
                required: true
              }]
            }
          : {})
      });
      if (!product || product.status !== "active" || !product.availability || product.is_archived) {
        throw new Error(`Product ${productId} is not available.`);
      }
      if (Number(product.stock) < quantity) throw new Error(`Insufficient stock for ${product.name}.`);
      const unitPrice = String(product.price);
      lines.push({ product, productId, quantity, unitPrice });
    }

    const totals = calculateOrderTotals(
      lines.map((line) => ({ unitPrice: line.unitPrice, quantity: line.quantity })),
      { taxRate, discountType, discountValue: discount, deliveryFee, serviceCharge }
    );
    const totalCents = totals.totalCents;
    let tendered = null;
    let changeDue = null;
    if (paymentMethod === "cash") {
      if (requireCashTendered && (cashTendered === null || cashTendered === undefined || cashTendered === "")) {
        throw new Error("Enter the cash amount received.");
      }
      if (cashTendered !== null && cashTendered !== undefined && cashTendered !== "") {
        const tenderedCents = toCents(cashTendered, "Cash tendered");
        if (tenderedCents < totalCents) throw new Error("Cash tendered is less than the sale total.");
        tendered = centsToMoney(tenderedCents);
        changeDue = centsToMoney(tenderedCents - totalCents);
      }
    }

    const orderNumber = `${channel.toUpperCase()}-${Date.now()}-${randomBytes(6).toString("hex")}`;
    const order = await Order.create(
      {
        order_number: orderNumber,
        customer_id: customerId,
        cashier_id: cashierId,
        channel,
        order_type: orderType,
        table_id: tableId,
        subtotal: totals.subtotal,
        tax: totals.tax,
        tax_rate: totals.taxRate,
        discount: totals.discount,
        delivery_fee: totals.deliveryFee,
        service_charge: totals.serviceCharge,
        total_amount: totals.total,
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
          unit_price: line.unitPrice,
          quantity: String(line.quantity),
          subtotal: centsToMoney(toCents(line.unitPrice, "Unit price") * BigInt(line.quantity))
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
        amount: totals.total,
        cash_tendered: tendered,
        change_due: changeDue,
        status: ["gcash", "cash_on_delivery"].includes(paymentMethod) ? "pending" : "verified"
      },
      { transaction }
    );

    await writeAudit({
      req,
      userId: performedBy,
      action: "ORDER_CREATED",
      entityType: "Order",
      entityId: order.id,
      details: { channel, order_number: orderNumber, total: totals.total },
      transaction
    });

    if (customerId) {
      const customer = await Customer.findByPk(customerId, { transaction });
      if (customer?.user_id) {
        await notifyUser(
          customer.user_id,
          "Order received",
          `Your order ${orderNumber} was received.`,
          `/orders/${order.id}`,
          transaction
        );
      }
    }

    return { order, payment };
  };
  return existingTransaction ? execute(existingTransaction) : sequelize.transaction(execute);
}

export async function findOrCreateCustomer({ name, phone, email = null, userId = null, transaction = null }) {
  const normalizedPhone = String(phone || "").trim();
  if (!normalizedPhone) throw new Error("A phone number is required.");
  const [customer] = await Customer.findOrCreate({
    where: { phone: normalizedPhone },
    defaults: { name: name || "Walk-in", email, user_id: userId },
    ...(transaction ? { transaction } : {})
  });
  if (customer.status !== "active" || customer.is_archived) throw new Error("That customer is not available.");
  return customer;
}
