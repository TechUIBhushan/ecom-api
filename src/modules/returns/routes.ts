import { Types } from "mongoose";
import { Response } from "express";
import { z } from "zod";
import { empty, field, pagination, route } from "../../platform/http";
import { ApiError, requireValue } from "../../platform/errors";
import { page, view } from "../../platform/page";
import { Store } from "../stores/models";
import { orderFor } from "../orders/routes";
import { notify } from "../orders/models";
import { receiveReturn } from "../inventory/stock";
import { Refund } from "../payments/models";
import { allocateRefund } from "../payments/refunds";
import { ReturnRequest, returnStates, withinReturnWindow } from "./models";

const filters = z.strictObject({
  ...pagination,
  status: z.enum(returnStates).optional(),
});
const storePath = "/stores/:storeId/returns";

async function list(
  input: z.output<typeof filters>,
  res: Response,
  scope: { user: Types.ObjectId } | { store: Types.ObjectId },
) {
  const rows = await page(
    input,
    res,
    "returns:" + JSON.stringify(scope),
    (where, sort, limit) =>
      ReturnRequest.find({
        ...scope,
        ...where,
        ...(input.status && { status: input.status }),
      })
        .sort(sort)
        .limit(limit)
        .lean(),
  );
  if ("user" in scope) return { status: 200, data: rows.map(view) };
  const refunds = await Refund.find({
    returnRequest: { $in: rows.map((row) => row._id) },
  })
    .select("returnRequest status")
    .lean();
  const statuses = new Map(
    refunds.map((row) => [String(row.returnRequest), row.status]),
  );
  return {
    status: 200,
    data: rows.map((row) => ({
      ...view(row),
      refundStatus: statuses.get(String(row._id)) ?? "NOT_REQUESTED",
    })),
  };
}
async function findReturn(
  id: string | undefined,
  scope: { user: Types.ObjectId } | { store: Types.ObjectId },
) {
  const row = await ReturnRequest.findOne({ _id: id, ...scope });
  if (!row) throw new ApiError(404, "RETURN_NOT_FOUND");
  return row;
}
route(
  "post",
  "/orders/:id/returns",
  "self",
  z.strictObject({ reason: field(500) }),
  async (input, { account, resourceId }) => {
    const order = await orderFor({ user: account._id }, resourceId);
    if (!withinReturnWindow(order))
      throw new ApiError(409, "RETURN_INELIGIBLE");
    // Serialize requests with retirement of the stock locations they will use.
    const locked = await Store.updateOne(
      { _id: order.store, deletedAt: null },
      { $inc: { __v: 1 } },
      { timestamps: false },
    );
    if (!locked.matchedCount) throw new ApiError(409, "RETURN_INELIGIBLE");
    const result = await ReturnRequest.create({
      ...input,
      order: order._id,
      user: order.user,
      store: order.store,
      status: "REQUESTED",
    });
    return { status: 201, data: view(result.toObject()) };
  },
);
route("get", "/returns", "self", filters, async (input, { account, res }) =>
  list(input, res, { user: account._id }),
);
route(
  "get",
  "/returns/:id",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    const row = await findReturn(resourceId, { user: account._id });
    const refund = await Refund.findOne({ returnRequest: row._id })
      .select("status")
      .lean();
    return {
      status: 200,
      data: {
        ...view(row.toObject()),
        refundStatus: refund?.status ?? "NOT_REQUESTED",
      },
    };
  },
);
route("get", storePath, "store.staff", filters, async (input, { store, res }) =>
  list(input, res, { store: store._id }),
);
route(
  "patch",
  storePath + "/:id",
  "store.manager",
  z.strictObject({ status: z.enum(["APPROVED", "REJECTED", "RECEIVED"]) }),
  async (input, { store, account, resourceId, transaction }) => {
    const row = await findReturn(resourceId, { store: store._id });
    if (row.status !== (input.status === "RECEIVED" ? "APPROVED" : "REQUESTED"))
      throw new ApiError(409, "INVALID_TRANSITION");
    if (input.status === "RECEIVED") {
      const order = await orderFor({ store: store._id }, String(row.order));
      if (order.status !== "DELIVERED")
        throw new ApiError(409, "INVALID_TRANSITION");
      for (const line of order.lines)
        await receiveReturn(
          requireValue(transaction, 500),
          {
            store: order.store,
            warehouse: line.warehouse,
            variant: line.variant,
          },
          line.quantity,
          row.id,
          account._id,
        );
      order.status = "RETURNED";
      await order.save();
      await notify(order);
    }
    row.status = input.status;
    await row.save();
    return { status: 200, data: view(row.toObject()) };
  },
);
route(
  "post",
  storePath + "/:id/refund",
  "store.manager",
  empty,
  async (_, { store, resourceId }) => {
    const row = await findReturn(resourceId, { store: store._id });
    if (row.status !== "RECEIVED")
      throw new ApiError(409, "RETURN_NOT_RECEIVED");
    const order = await orderFor({ store: store._id }, String(row.order));
    if (await Refund.exists({ order: order._id }))
      throw new ApiError(409, "REFUND_ALREADY_REQUESTED");
    return { status: 202, data: await allocateRefund(order, row._id) };
  },
  true,
);
