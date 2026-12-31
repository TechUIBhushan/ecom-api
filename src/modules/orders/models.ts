import { model, Schema } from "mongoose";
import {
  date,
  text,
  user,
  addressFields,
  money,
  options,
  reference,
  removed,
} from "../../platform/schema";
import { quantity } from "../cart/models";
const currency = {
  type: String,
  enum: ["INR"],
  default: "INR",
  required: true,
} as const;
const checkoutSchema = new Schema(
  {
    user,
    currency,
    total: money,
    status: {
      type: String,
      enum: ["PENDING", "PAID", "CANCELLED"],
      required: true,
    },
    expiresAt: date,
    cancelReason: { type: String, maxlength: 200 },
  },
  options,
);
checkoutSchema.index({ status: 1, expiresAt: 1 });
checkoutSchema.index({ user: 1, createdAt: -1 });
export const Checkout = model("Checkout", checkoutSchema);

const embedded = { _id: false, strict: "throw" } as const;
const line = new Schema(
  {
    product: reference("Product"),
    variant: reference("Variant"),
    warehouse: reference("Warehouse"),
    name: text(),
    sku: text(),
    label: text(),
    unitPrice: money,
    quantity,
    taxBps: { ...money, max: 10000 },
    tax: money,
    discount: money,
  },
  embedded,
);
export const statuses = [
  "PENDING",
  "CONFIRMED",
  "PACKED",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED",
  "RETURNED",
] as const;
const orderSchema = new Schema(
  {
    user,
    store: reference("Store"),
    checkout: reference("Checkout"),
    status: { type: String, enum: statuses, required: true },
    lines: {
      type: [line],
      required: true,
      immutable: true,
      validate: (lines: unknown[]) => lines.length > 0 && lines.length <= 100,
    },
    address: {
      type: new Schema(addressFields, embedded),
      required: true,
      immutable: true,
    },
    couponCode: { type: String, maxlength: 40 },
    currency,
    subtotal: money,
    discount: money,
    tax: money,
    shipping: money,
    total: money,
    deliveredAt: Date,
    cancelReason: { type: String, maxlength: 200 },
    ...removed,
  },
  options,
);
for (const field of [
  "user",
  "store",
  "checkout",
  "couponCode",
  "currency",
  "subtotal",
  "discount",
  "tax",
  "shipping",
  "total",
])
  orderSchema.path(field).immutable(true);
orderSchema.index({ createdAt: -1, _id: -1 });
orderSchema.index({ checkout: 1, store: 1 }, { unique: true });
orderSchema.index({ user: 1, status: 1, "lines.variant": 1 });
orderSchema.index({ user: 1, createdAt: -1, _id: -1 });
orderSchema.index({ store: 1, status: 1, createdAt: -1, _id: -1 });
orderSchema.index({ store: 1, createdAt: -1, _id: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
export const Order = model("Order", orderSchema);
export type Purchase = InstanceType<typeof Order>;

const shipmentSchema = new Schema(
  {
    order: reference("Order"),
    store: reference("Store"),
    provider: text(),
    tracking: text(),
    status: {
      type: String,
      enum: ["SHIPPED", "IN_TRANSIT", "DELIVERED"],
      required: true,
    },
    eventAt: date,
  },
  options,
);
shipmentSchema.index({ order: 1 }, { unique: true });
shipmentSchema.index({ provider: 1, tracking: 1 }, { unique: true });
shipmentSchema.index({ store: 1, status: 1 });
export const Shipment = model("Shipment", shipmentSchema);

const notificationSchema = new Schema(
  { user, key: text(200), message: text(500), readAt: Date },
  options,
);
notificationSchema.index({ user: 1, key: 1 }, { unique: true });
notificationSchema.index({ user: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ user: 1, createdAt: -1, _id: -1 });
export const Notification = model("Notification", notificationSchema);
export function notify(order: Purchase) {
  return Notification.create({
    user: order.user,
    key: "order:" + order.id + ":" + order.status,
    message: "Order " + order.id + " is " + order.status.toLowerCase() + ".",
  });
}
