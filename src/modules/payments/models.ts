import { model, Schema } from "mongoose";
import { money, options, reference, text, user } from "../../platform/schema";

const currency = { type: String, enum: ["INR"], required: true } as const;
const paymentSchema = new Schema(
  {
    checkout: reference("Checkout"),
    user,
    provider: text(),
    merchantRef: text(),
    providerRef: { type: String, maxlength: 200 },
    amount: money,
    currency,
    refundable: money,
    status: {
      type: String,
      enum: ["INITIATED", "CAPTURED", "FAILED"],
      required: true,
    },
  },
  options,
);
paymentSchema.index({ checkout: 1 }, { unique: true });
paymentSchema.index({ merchantRef: 1 }, { unique: true });
paymentSchema.index(
  { provider: 1, providerRef: 1 },
  {
    unique: true,
    partialFilterExpression: { providerRef: { $type: "string" } },
  },
);
export const Payment = model("Payment", paymentSchema);

// A pending refund is the durable dispatch request for the payment worker.
const refundSchema = new Schema(
  {
    payment: reference("Payment"),
    order: reference("Order"),
    merchantRef: text(),
    amount: money,
    currency,
    status: {
      type: String,
      enum: ["PENDING", "SETTLED", "FAILED"],
      required: true,
    },
  },
  options,
);
refundSchema.index({ order: 1 }, { unique: true });
refundSchema.index({ merchantRef: 1 }, { unique: true });
refundSchema.index({ payment: 1, status: 1 });
refundSchema.index({ status: 1, createdAt: 1 });
export const Refund = model("Refund", refundSchema);
