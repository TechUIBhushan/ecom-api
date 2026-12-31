import { ClientSession } from "mongoose";
import { ApiError } from "../../platform/errors";
import { LocalIntent } from "../../adapters/local";
import { cancelPending } from "../orders/cancellation";
import { Checkout, Order, notify } from "../orders/models";
import { Charge } from "./models";
import { allocateRefund } from "./refunds";

export async function settle(
  session: ClientSession,
  payment: Charge,
  intent: InstanceType<typeof LocalIntent>,
  capturedAt = intent.updatedAt,
) {
  if (
    payment.provider !== "local" ||
    intent.merchantRef !== payment.merchantRef ||
    !payment.user.equals(intent.user) ||
    payment.amount !== intent.amount ||
    payment.currency !== intent.currency ||
    (payment.providerRef && payment.providerRef !== intent.providerRef)
  )
    throw new ApiError(409, "PAYMENT_MISMATCH");
  if (intent.status === "PENDING") throw new ApiError(409, "PAYMENT_PENDING");
  if (payment.status === "CAPTURED" || payment.status === intent.status) return;
  payment.providerRef = intent.providerRef;
  if (intent.status === "FAILED") {
    payment.status = "FAILED";
    await payment.save();
    await cancelPending(session, payment.checkout, "Payment failed");
    return;
  }
  const checkout = await Checkout.findOne({
    _id: payment.checkout,
    user: payment.user,
    total: payment.amount,
    currency: payment.currency,
  });
  if (!checkout) throw new ApiError(409, "CHECKOUT_MISMATCH");
  const captured = await Checkout.updateOne(
    { _id: checkout._id, status: "PENDING", expiresAt: { $gt: new Date() } },
    { status: "PAID" },
  );
  payment.status = "CAPTURED";
  payment.capturedAt = capturedAt;
  payment.refundable = payment.amount;
  await payment.save();
  if (!captured.matchedCount && checkout.status === "PENDING")
    await cancelPending(session, checkout._id, "Payment timeout");
  const orders = await Order.find({
    checkout: checkout._id,
    user: payment.user,
  });
  if (
    !orders.length ||
    orders.reduce((sum, order) => sum + order.total, 0) !== payment.amount
  )
    throw new ApiError(409, "CHECKOUT_MISMATCH");
  for (const order of orders) {
    if (captured.matchedCount && order.status === "PENDING") {
      order.status = "CONFIRMED";
      await order.save();
      await notify(order);
    } else if (!captured.matchedCount && order.status === "CANCELLED") {
      await allocateRefund(order);
    } else throw new ApiError(409, "INVALID_TRANSITION");
  }
}
