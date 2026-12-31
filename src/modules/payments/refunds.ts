import { Types } from "mongoose";
import { ApiError } from "../../platform/errors";
import { Purchase } from "../orders/models";
import { Payment, Refund, DispatchJob } from "./models";

export async function allocateRefund(
  order: Purchase,
  returnRequest?: Types.ObjectId,
) {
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
  const refund = await Refund.create({
    payment: payment._id,
    order: order._id,
    returnRequest,
    merchantRef: "refund-" + order.id,
    amount: order.total,
    currency: order.currency,
    status: "PENDING",
  });
  const job = await DispatchJob.create({
    kind: "REFUND",
    resource: refund._id,
  });
  return { operationId: job._id, refundId: refund._id, status: refund.status };
}
