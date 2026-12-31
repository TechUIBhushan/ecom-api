import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { field, id, pagination, route } from "../../platform/http";
import { ApiError } from "../../platform/errors";
import { Audit, User } from "../../platform/models";
import { page, view } from "../../platform/page";
import { Balance, Warehouse } from "../inventory/models";
import { Checkout, Order, statuses } from "../orders/models";
import { Payment, Refund } from "../payments/models";

const dates = { from: z.iso.datetime(), to: z.iso.datetime() };
const listFilters = {
  ...pagination,
  storeId: id.optional(),
  from: dates.from.optional(),
  to: dates.to.optional(),
};
function listRange({ from, to }: { from?: string; to?: string }) {
  const start = from && new Date(from);
  const end = to && new Date(to);
  if (start && end && start >= end) throw new ApiError(400, "INVALID_RANGE");
  return start || end
    ? { createdAt: { ...(start && { $gte: start }), ...(end && { $lt: end }) } }
    : {};
}
route(
  "get",
  "/admin/orders",
  "orders.read",
  z.strictObject({ ...listFilters, status: z.enum(statuses).optional() }),
  async (input, { res }) => {
    const range = listRange(input);
    const rows = await page(input, res, "admin-orders", (where, sort, limit) =>
      Order.find({
        ...where,
        ...range,
        deletedAt: null,
        ...(input.storeId && { store: input.storeId }),
        ...(input.status && { status: input.status }),
      })
        .sort(sort)
        .limit(limit)
        .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);
route(
  "get",
  "/admin/audit-logs",
  "audit.read",
  z.strictObject({
    ...listFilters,
    actorId: id.optional(),
    action: field().optional(),
  }),
  async (input, { res }) => {
    const range = listRange(input);
    const rows = await page(input, res, "admin-audit", (where, sort, limit) =>
      Audit.find({
        ...where,
        ...range,
        // Store status writes identify the store by resourceId. Keep this
        // alternative separate from the cursor's own $or predicate.
        ...(input.storeId && {
          $and: [{
            $or: [
              { store: input.storeId },
              {
                action: "patch /admin/stores/:id/status",
                resourceId: new RegExp("^" + input.storeId + "$", "i"),
              },
            ],
          }],
        }),
        ...(input.actorId && { actor: input.actorId }),
        ...(input.action && { action: input.action }),
      })
        .sort(sort)
        .limit(limit)
        .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);

function reportRange({ from, to }: { from: string; to: string }) {
  const range = { $gte: new Date(from), $lt: new Date(to) };
  if (range.$gte >= range.$lt) throw new ApiError(422, "INVALID_RANGE");
  return range;
}
function total(amount = 0) {
  if (!Number.isSafeInteger(amount))
    throw new ApiError(422, "REPORT_TOTAL_OVERFLOW");
  return amount;
}

route(
  "get",
  "/admin/reports/sales",
  "reports.read",
  z.strictObject({ ...dates, storeId: id.optional() }),
  async (input) => {
    const range = reportRange(input);
    const store = input.storeId && new Types.ObjectId(input.storeId);
    const data = await mongoose.connection.transaction(
      async () => {
        // Older payments predate the explicit capture and settlement timestamps.
        const [sales] = await Payment.aggregate<{ amount: number }>([
          {
            $match: {
              status: "CAPTURED",
              $or: [
                { capturedAt: range },
                { capturedAt: null, createdAt: range },
              ],
            },
          },
          {
            $lookup: {
              from: Order.collection.name,
              localField: "checkout",
              foreignField: "checkout",
              as: "orders",
            },
          },
          { $unwind: "$orders" },
          ...(store ? [{ $match: { "orders.store": store } }] : []),
          { $group: { _id: null, amount: { $sum: "$orders.total" } } },
        ]);
        const [returns] = await Refund.aggregate<{ amount: number }>([
          {
            $match: {
              status: "SETTLED",
              $or: [
                { settledAt: range },
                { settledAt: null, updatedAt: range },
              ],
            },
          },
          ...(store
            ? [
                {
                  $lookup: {
                    from: Order.collection.name,
                    localField: "order",
                    foreignField: "_id",
                    as: "order",
                  },
                },
                { $match: { "order.store": store } },
              ]
            : []),
          { $group: { _id: null, amount: { $sum: "$amount" } } },
        ]);
        const captured = total(sales?.amount);
        const refunded = total(returns?.amount);
        return { captured, refunded, net: captured - refunded };
      },
      { readConcern: { level: "snapshot" } },
    );
    return { status: 200, data };
  },
);

route(
  "get",
  "/admin/reports/inventory",
  "reports.read",
  z.strictObject({ storeId: id.optional(), warehouseId: id.optional() }),
  async (input) => {
    const store = input.storeId && new Types.ObjectId(input.storeId);
    const warehouse =
      input.warehouseId && new Types.ObjectId(input.warehouseId);
    const filter = { deletedAt: null, ...(store && { store }) };
    if (warehouse && !(await Warehouse.exists({ ...filter, _id: warehouse })))
      throw new ApiError(404, "WAREHOUSE_NOT_FOUND");
    const [row] = await Balance.aggregate<{
      available: number;
      reserved: number;
      inspection: number;
      lowStockCount: number;
    }>([
      { $match: { ...filter, ...(warehouse && { warehouse }) } },
      {
        $group: {
          _id: null,
          available: { $sum: "$available" },
          reserved: { $sum: "$reserved" },
          inspection: { $sum: "$inspection" },
          lowStockCount: {
            $sum: { $cond: [{ $lte: ["$available", "$threshold"] }, 1, 0] },
          },
        },
      },
    ]);
    return {
      status: 200,
      data: {
        available: total(row?.available),
        reserved: total(row?.reserved),
        inspection: total(row?.inspection),
        lowStockCount: row?.lowStockCount ?? 0,
      },
    };
  },
);

route(
  "get",
  "/admin/reports/customers",
  "reports.read",
  z.strictObject(dates),
  async (input) => {
    const range = reportRange(input);
    const data = await mongoose.connection.transaction(
      async () => {
        const registrations = await User.countDocuments({ createdAt: range });
        // Count a paid checkout once regardless of how many stores fulfilled it.
        const [row] = await Payment.aggregate<{
          uniqueBuyers: number;
          repeatBuyers: number;
        }>([
          {
            $match: {
              status: "CAPTURED",
              $or: [
                { capturedAt: range },
                { capturedAt: null, createdAt: range },
              ],
            },
          },
          {
            $lookup: {
              from: Checkout.collection.name,
              localField: "checkout",
              foreignField: "_id",
              as: "checkout",
            },
          },
          { $match: { "checkout.status": "PAID" } },
          { $group: { _id: "$user", purchases: { $sum: 1 } } },
          {
            $group: {
              _id: null,
              uniqueBuyers: { $sum: 1 },
              repeatBuyers: {
                $sum: { $cond: [{ $gt: ["$purchases", 1] }, 1, 0] },
              },
            },
          },
        ]);
        return {
          registrations,
          uniqueBuyers: row?.uniqueBuyers ?? 0,
          repeatBuyers: row?.repeatBuyers ?? 0,
        };
      },
      { readConcern: { level: "snapshot" } },
    );
    return { status: 200, data };
  },
);
