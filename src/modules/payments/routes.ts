import { z } from "zod";
import { route, id, field, empty } from "../../platform/http";
import { view } from "../../platform/page";
import { ApiError, requireValue } from "../../platform/errors";
import { localKey } from "../../adapters/signature";
import { LocalIntent } from "../../adapters/local";
import { Checkout } from "../orders/models";
import { Charge, Payment, Refund, DispatchJob } from "./models";
import { settle } from "./settlement";

async function paymentView(payment: Charge) {
  const refunds = await Refund.find({ payment: payment._id, status: "SETTLED" })
    .select("amount")
    .lean();
  const refunded = refunds.reduce((sum, refund) => sum + refund.amount, 0);
  return {
    ...view(payment.toObject()),
    refunded,
    refundStatus: !refunds.length
      ? "NONE"
      : refunded === payment.amount
        ? "FULL"
        : "PARTIAL",
  };
}
route(
  "post",
  "/payments/initiate",
  "self",
  z.strictObject({ checkoutId: id, provider: z.literal("local") }),
  async (input, { account }) => {
    localKey();
    const checkout = await Checkout.findOneAndUpdate(
      {
        _id: input.checkoutId,
        user: account._id,
        status: "PENDING",
        expiresAt: { $gt: new Date() },
      },
      { $inc: { __v: 1 } },
      { timestamps: false },
    );
    if (!checkout) throw new ApiError(409, "CHECKOUT_UNAVAILABLE");
    const payment = await Payment.create({
      checkout: checkout._id,
      user: account._id,
      provider: input.provider,
      merchantRef: "pay-" + checkout.id,
      amount: checkout.total,
      currency: checkout.currency,
      refundable: 0,
      status: "INITIATED",
    });
    await DispatchJob.create({ kind: "PAYMENT", resource: payment._id });
    return {
      status: 202,
      data: {
        paymentId: payment._id,
        merchantRef: payment.merchantRef,
        status: payment.status,
      },
    };
  },
  true,
);
route(
  "get",
  "/payments/:id",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    const payment = await Payment.findOne({
      _id: resourceId,
      user: account._id,
    });
    if (!payment) throw new ApiError(404, "PAYMENT_NOT_FOUND");
    const checkout = await Checkout.findOne({
      _id: payment.checkout,
      user: account._id,
    }).lean();
    if (!checkout) throw new ApiError(404, "CHECKOUT_NOT_FOUND");
    return {
      status: 200,
      data: {
        ...(await paymentView(payment)),
        checkoutStatus: checkout.status,
        expiresAt: checkout.expiresAt,
      },
    };
  },
);
route(
  "post",
  "/payments/verify",
  "self",
  z.strictObject({ paymentId: id, providerRef: field(200) }),
  async (input, { account, transaction }) => {
    localKey();
    const payment = await Payment.findOne({
      _id: input.paymentId,
      user: account._id,
    });
    if (!payment) throw new ApiError(404, "PAYMENT_NOT_FOUND");
    const intent = await LocalIntent.findOne({
      merchantRef: payment.merchantRef,
      providerRef: input.providerRef,
    });
    if (!intent) throw new ApiError(409, "PAYMENT_MISMATCH");
    await settle(requireValue(transaction, 500), payment, intent);
    return { status: 200, data: await paymentView(payment) };
  },
  true,
);
