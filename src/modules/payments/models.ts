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
    capturedAt: Date,
    status: {
      type: String,
      enum: ["INITIATED", "CAPTURED", "FAILED"],
      required: true,
    },
  },
  options,
);
paymentSchema.index({ status: 1, capturedAt: 1 });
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

// Each store order can allocate one refund.
const refundSchema = new Schema(
  {
    payment: reference("Payment"),
    settledAt: Date,
    returnRequest: { ...reference("ReturnRequest"), required: false },
    providerRef: { type: String, maxlength: 200 },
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
refundSchema.index({ status: 1, settledAt: 1 });
refundSchema.index({ order: 1 }, { unique: true });
refundSchema.index({ merchantRef: 1 }, { unique: true });
refundSchema.index({ payment: 1, status: 1 });
refundSchema.index({ status: 1, createdAt: 1 });
export const Refund = model("Refund", refundSchema);

const eventSchema = new Schema(
  {
    channel: text(),
    provider: text(),
    eventId: text(200),
    digest: text(),
  },
  options,
);
eventSchema.index({ channel: 1, provider: 1, eventId: 1 }, { unique: true });
export const ProviderEvent = model("ProviderEvent", eventSchema);

const jobSchema = new Schema(
  {
    kind: { type: String, enum: ["PAYMENT", "REFUND"], required: true },
    resource: { type: Schema.Types.ObjectId, required: true },
    state: {
      type: String,
      enum: ["READY", "LEASED", "DONE", "DEAD"],
      default: "READY",
      required: true,
    },
    dueAt: { type: Date, default: Date.now, required: true },
    lease: String,
    attempts: { ...money, default: 0 },
  },
  options,
);
jobSchema.index({ kind: 1, resource: 1 }, { unique: true });
jobSchema.index({ state: 1, dueAt: 1 });
export const DispatchJob = model("DispatchJob", jobSchema);
export type Charge = InstanceType<typeof Payment>;
