import { z } from "zod";
import { route, pagination, field } from "../../platform/http";
import { ApiError, requireValue } from "../../platform/errors";
import { page, view } from "../../platform/page";
import { dispatch } from "../inventory/stock";
import { Order, Shipment, statuses, notify } from "./models";
import { orderFor } from "./routes";

const base = "/stores/:storeId/orders";
const filters = z.strictObject({
  ...pagination,
  status: z.enum(statuses).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});
route("get", base, "store.staff", filters, async (input, { store, res }) => {
  const from = input.from && new Date(input.from);
  const to = input.to && new Date(input.to);
  if (from && to && from >= to) throw new ApiError(400, "INVALID_RANGE");
  const rows = await page(
    input,
    res,
    "store-orders:" + store.id,
    (where, sort, limit) =>
      Order.find({
        ...where,
        store: store._id,
        deletedAt: null,
        ...(input.status && { status: input.status }),
        ...((from || to) && {
          createdAt: { ...(from && { $gte: from }), ...(to && { $lt: to }) },
        }),
      })
        .sort(sort)
        .limit(limit)
        .lean(),
  );
  return { status: 200, data: rows.map(view) };
});
route(
  "get",
  base + "/:id",
  "store.staff",
  z.strictObject({}),
  async (_, { store, resourceId }) => {
    const order = await orderFor({ store: store._id }, resourceId);
    const shipment = await Shipment.findOne({
      store: store._id,
      order: order._id,
    }).lean();
    return {
      status: 200,
      data: { ...view(order.toObject()), shipment: shipment && view(shipment) },
    };
  },
);
route(
  "patch",
  base + "/:id/status",
  "store.staff",
  z.strictObject({ status: z.literal("PACKED") }),
  async (input, { store, resourceId }) => {
    const order = await orderFor({ store: store._id }, resourceId);
    if (order.status !== "CONFIRMED")
      throw new ApiError(409, "INVALID_TRANSITION");
    order.status = input.status;
    await order.save();
    await notify(order);
    return { status: 200, data: view(order.toObject()) };
  },
);
route(
  "post",
  base + "/:id/shipments",
  "store.staff",
  z.strictObject({ provider: field(), tracking: field() }),
  async (input, { store, resourceId, account, transaction }) => {
    const order = await orderFor({ store: store._id }, resourceId);
    if (order.status !== "PACKED")
      throw new ApiError(409, "INVALID_TRANSITION");
    const shipment = await Shipment.create({
      ...input,
      store: store._id,
      order: order._id,
      status: "SHIPPED",
      eventAt: new Date(),
    });
    for (const line of order.lines) {
      await dispatch(
        requireValue(transaction, 500),
        { store: store._id, warehouse: line.warehouse, variant: line.variant },
        line.quantity,
        order.id,
        account._id,
      );
    }
    order.status = "SHIPPED";
    await order.save();
    await notify(order);
    return { status: 201, data: view(shipment.toObject()) };
  },
);
route(
  "patch",
  "/stores/:storeId/shipments/:id",
  "store.staff",
  z.strictObject({ status: z.enum(["IN_TRANSIT", "DELIVERED"]) }),
  async (input, { store, resourceId }) => {
    const shipment = await Shipment.findOne({
      _id: resourceId,
      store: store._id,
    });
    if (!shipment) throw new ApiError(404, "SHIPMENT_NOT_FOUND");
    // Manual transit updates preserve the last carrier timestamp for webhook ordering.
    const eventAt =
      shipment.provider === "local" && input.status === "IN_TRANSIT"
        ? shipment.eventAt
        : new Date();
    await advanceShipment(shipment, input.status, eventAt);
    return { status: 200, data: view(shipment.toObject()) };
  },
);

export async function advanceShipment(
  shipment: InstanceType<typeof Shipment>,
  status: "IN_TRANSIT" | "DELIVERED",
  eventAt: Date,
) {
  if (shipment.status === "DELIVERED" || shipment.status === status)
    throw new ApiError(409, "INVALID_TRANSITION");
  const order = await orderFor(
    { store: shipment.store },
    String(shipment.order),
  );
  if (order.status !== "SHIPPED") throw new ApiError(409, "INVALID_TRANSITION");
  shipment.status = status;
  shipment.eventAt = eventAt;
  await shipment.save();
  if (status === "DELIVERED") {
    order.status = "DELIVERED";
    order.deliveredAt = shipment.eventAt;
    await order.save();
    await notify(order);
  }
}
