import { model, Schema } from "mongoose";
import { randomUUID } from "node:crypto";
import { money, options, text, user } from "../platform/schema";
import { localKey } from "./signature";
import type { Charge, Refund } from "../modules/payments/models";

// The simulator owns a separate ledger so the worker can replay a dispatch
// after a crash between provider acceptance and the API's transaction.
const intentSchema = new Schema(
  {
    merchantRef: text(),
    providerRef: text(),
    user,
    amount: money,
    currency: text(3),
    status: {
      type: String,
      enum: ["PENDING", "CAPTURED", "FAILED"],
      required: true,
    },
  },
  options,
);
intentSchema.index({ merchantRef: 1 }, { unique: true });
intentSchema.index({ providerRef: 1 }, { unique: true });
export const LocalIntent = model("LocalIntent", intentSchema);
const receiptSchema = new Schema(
  {
    merchantRef: text(),
    providerRef: text(),
    chargeRef: text(),
    amount: money,
    currency: text(3),
  },
  options,
);
receiptSchema.index({ merchantRef: 1 }, { unique: true });
export const LocalReceipt = model("LocalReceipt", receiptSchema);

export async function dispatchPayment(payment: Charge) {
  localKey();
  if (payment.provider !== "local") throw new Error("Unexpected provider");
  const { merchantRef, user, amount, currency } = payment;
  return LocalIntent.findOneAndUpdate(
    { merchantRef, user, amount, currency },
    { $setOnInsert: { providerRef: randomUUID(), status: "PENDING" } },
    { upsert: true, returnDocument: "after", timestamps: false },
  );
}

export async function dispatchRefund(
  payment: Charge,
  refund: InstanceType<typeof Refund>,
) {
  localKey();
  if (
    payment.provider !== "local" ||
    !payment.providerRef ||
    payment.status !== "CAPTURED" ||
    refund.currency !== payment.currency ||
    refund.amount > payment.amount
  )
    throw new Error("Invalid refund");
  const captured = await LocalIntent.exists({
    merchantRef: payment.merchantRef,
    providerRef: payment.providerRef,
    user: payment.user,
    amount: payment.amount,
    currency: payment.currency,
    status: "CAPTURED",
  });
  if (!captured) throw new Error("Provider capture not found");
  const { merchantRef, amount, currency } = refund;
  return LocalReceipt.findOneAndUpdate(
    { merchantRef, chargeRef: payment.providerRef, amount, currency },
    { $setOnInsert: { providerRef: randomUUID() } },
    { upsert: true, returnDocument: "after" },
  );
}
