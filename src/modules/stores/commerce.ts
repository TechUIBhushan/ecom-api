import { ReturnRequest, returnWindow } from "../returns/models";
import { Types } from "mongoose";

import { Balance, lowStock } from "../inventory/models";

import { Order as Orders } from "../orders/models";
export function purchased(user: Types.ObjectId, product: Types.ObjectId) {
  return Orders.exists({
    user,
    "lines.product": product,
    status: { $in: ["DELIVERED", "RETURNED"] },
  });
}
export function hasStock(
  store: Types.ObjectId,
  variants?: Types.ObjectId[],
  warehouse?: Types.ObjectId,
) {
  return Balance.exists({
    store,
    ...(warehouse && { warehouse }),
    ...(variants && { variant: { $in: variants } }),
    $or: [
      { available: { $gt: 0 } },
      { reserved: { $gt: 0 } },
      { inspection: { $gt: 0 } },
    ],
  });
}
export function hasOpenOrders(
  store: Types.ObjectId,
  warehouse?: Types.ObjectId,
) {
  return Orders.exists({
    store,
    ...(warehouse && { "lines.warehouse": warehouse }),
    status: { $in: ["PENDING", "CONFIRMED", "PACKED", "SHIPPED"] },
  });
}
// Prevent retiring the variant or warehouse while an order can still send units to inspection.
export async function hasReturnableStock(store: Types.ObjectId, lines: object) {
  const rows = await Orders.aggregate([
    {
      $match: {
        store,
        lines: { $elemMatch: lines },
        status: { $in: ["SHIPPED", "DELIVERED"] },
        deletedAt: null,
      },
    },
    {
      $lookup: {
        from: ReturnRequest.collection.name,
        localField: "_id",
        foreignField: "order",
        as: "returns",
      },
    },
    {
      $match: {
        $or: [
          { status: "SHIPPED" },
          {
            deliveredAt: { $gt: new Date(Date.now() - returnWindow) },
            "returns.0": { $exists: false },
          },
          { "returns.status": { $in: ["REQUESTED", "APPROVED"] } },
        ],
      },
    },
    { $limit: 1 },
  ]);
  return rows.length > 0;
}
export async function dashboard(store: Types.ObjectId, from: Date, to: Date) {
  const [summary] = await Orders.aggregate<{
    orders: number;
    netSales: number;
  }>([
    { $match: { store, createdAt: { $gte: from, $lt: to } } },
    {
      $group: {
        _id: null,
        orders: { $sum: 1 },
        netSales: {
          $sum: {
            $cond: [
              {
                $in: [
                  "$status",
                  ["CONFIRMED", "PACKED", "SHIPPED", "DELIVERED"],
                ],
              },
              "$total",
              0,
            ],
          },
        },
      },
    },
  ]);
  const lowStockCount = await Balance.countDocuments({
    store,
    ...lowStock,
  });
  return {
    orders: summary?.orders ?? 0,
    netSales: summary?.netSales ?? 0,
    lowStockCount,
  };
}
