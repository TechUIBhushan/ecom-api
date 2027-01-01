import { ReturnRequest, withinReturnWindow } from "../returns/models";
import { Types } from "mongoose";
import { z } from "zod";
import { route, pagination, id, empty, field } from "../../platform/http";
import { ApiError, requireValue } from "../../platform/errors";
import { page, view } from "../../platform/page";
import { addItems } from "../cart/service";
import { Payment } from "../payments/models";
import { Order, Purchase, Shipment, statuses } from "./models";
import { cancel } from "./cancellation";

export async function orderFor(
  scope: { user: Types.ObjectId } | { store: Types.ObjectId },
  orderId?: string,
) {
  const row = await Order.findOne({ ...scope, _id: orderId, deletedAt: null });
  if (!row) throw new ApiError(404, "ORDER_NOT_FOUND");
  return row;
}
function customerView(order: Purchase) {
  const { lines, ...rest } = view(order.toObject());
  return { ...rest, lines: lines.map(({ warehouse, ...line }) => line) };
}
const base = "/orders/:id";
route(
  "get",
  "/orders",
  "self",
  z.strictObject({
    ...pagination,
    status: z.enum(statuses).optional(),
    checkoutId: id.optional(),
  }),
  async (input, { account, res }) => {
    const rows = await page(
      input,
      res,
      "orders:" + account.id,
      (where, sort, limit) =>
        Order.find({
          ...where,
          user: account._id,
          deletedAt: null,
          ...(input.status && { status: input.status }),
          ...(input.checkoutId && { checkout: input.checkoutId }),
        })
          .sort(sort)
          .limit(limit),
    );
    return { status: 200, data: rows.map(customerView) };
  },
);
function capturedPayment(order: Purchase) {
  return Payment.findOne({
    user: order.user,
    checkout: order.checkout,
    status: "CAPTURED",
  });
}
route("get", base, "self", empty, async (_, { account, resourceId }) => {
  const order = await orderFor({ user: account._id }, resourceId);
  const request = await ReturnRequest.exists({
    order: order._id,
    user: account._id,
  });
  const invoiceAvailable =
    order.status !== "PENDING" &&
    !!(await capturedPayment(order).select("_id"));
  return {
    status: 200,
    data: {
      ...customerView(order),
      invoiceAvailable,
      canReturn: !request && withinReturnWindow(order),
      returnId: request?._id,
    },
  };
});
route(
  "post",
  base + "/cancel",
  "self",
  z.strictObject({ reason: field(200) }),
  async (input, { account, resourceId, transaction }) => {
    const order = await orderFor({ user: account._id }, resourceId);
    return {
      status: 200,
      data: await cancel(requireValue(transaction, 500), order, input.reason),
    };
  },
  true,
);
route(
  "get",
  base + "/tracking",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    const order = await orderFor({ user: account._id }, resourceId);
    const shipment = await Shipment.findOne({ order: order._id }).lean();
    return {
      status: 200,
      data: view(requireValue(shipment, 404, "SHIPMENT_NOT_FOUND")),
    };
  },
);
route(
  "get",
  base + "/invoice",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    const order = await orderFor({ user: account._id }, resourceId);
    const payment = await capturedPayment(order);
    if (!payment || order.status === "PENDING")
      throw new ApiError(409, "UNPAID");
    return {
      status: 200,
      data: {
        ...customerView(order),
        paymentReference: payment.providerRef ?? payment.merchantRef,
      },
    };
  },
);
route(
  "post",
  base + "/reorder",
  "self",
  z.strictObject({ version: z.int().nonnegative() }),
  async (input, { account, resourceId }) => {
    const order = await orderFor({ user: account._id }, resourceId);
    const items = order.lines.map((line) => ({
      variantId: String(line.variant),
      quantity: line.quantity,
    }));
    return {
      status: 200,
      data: await addItems(account._id, items, input.version, true),
    };
  },
);
