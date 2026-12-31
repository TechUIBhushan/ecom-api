import mongoose, { ClientSession, Types } from "mongoose";
import { ApiError } from "../../platform/errors";
import { release } from "../inventory/stock";
import { Payment, Refund } from "../payments/models";
import { Checkout, Order, Purchase, notify } from "./models";

async function cancelOrder(
  session: ClientSession,
  order: Purchase,
  reason: string,
) {
  for (const line of order.lines)
    await release(session, order.store, line.variant, order.id);
  order.status = "CANCELLED";
  order.cancelReason = reason;
  await order.save();
  await notify(order);
}

// Payment failure, customer cancellation and expiry contend for the same pending group.
export async function cancelPending(
  session: ClientSession,
  checkoutId: Types.ObjectId,
  reason: string,
  expiredAt?: Date,
) {
  const checkout = await Checkout.findOneAndUpdate(
    {
      _id: checkoutId,
      status: "PENDING",
      ...(expiredAt && { expiresAt: { $lte: expiredAt } }),
    },
    { status: "CANCELLED", cancelReason: reason },
  );
  if (!checkout) return null;
  const orders = await Order.find({ checkout: checkoutId });
  if (!orders.length || orders.some((order) => order.status !== "PENDING"))
    throw new ApiError(409, "INVALID_TRANSITION");
  for (const order of orders) await cancelOrder(session, order, reason);
  return {
    orderIds: orders.map((order) => order._id),
    refundStatus: "NOT_REQUIRED",
  };
}
export async function cancel(
  session: ClientSession,
  order: Purchase,
  reason: string,
) {
  if (order.status === "PENDING") {
    const result = await cancelPending(session, order.checkout, reason);
    if (!result) throw new ApiError(409, "INVALID_TRANSITION");
    return result;
  }
  if (order.status !== "CONFIRMED")
    throw new ApiError(409, "INVALID_TRANSITION");
  const payment = await Payment.findOneAndUpdate(
    {
      checkout: order.checkout,
      user: order.user,
      status: "CAPTURED",
      currency: order.currency,
      refundable: { $gte: order.total },
    },
    { $inc: { refundable: -order.total } },
  );
  if (!payment) throw new ApiError(409, "REFUND_UNAVAILABLE");
  await Refund.create({
    order: order._id,
    payment: payment._id,
    merchantRef: "cancel-" + order.id,
    currency: order.currency,
    amount: order.total,
    status: "PENDING",
  });
  await cancelOrder(session, order, reason);
  return { orderIds: [order._id], refundStatus: "PENDING" };
}

export async function expireHolds(now = new Date()) {
  const due = Checkout.find({ status: "PENDING", expiresAt: { $lte: now } })
    .sort({ expiresAt: 1 })
    .select("_id")
    .lean()
    .cursor();
  let expired = 0;
  for await (const row of due) {
    try {
      const result = await mongoose.connection.transaction((session) =>
        cancelPending(session, row._id, "Payment timeout", now),
      );
      if (result) expired++;
    } catch {
      // A failed transaction leaves this checkout pending for the next pass.
      console.error("Hold release failed for checkout", String(row._id));
    }
  }
  return expired;
}
