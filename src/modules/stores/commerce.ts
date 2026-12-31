import { model, Schema, Types } from "mongoose";

import { Balance, lowStock } from "../inventory/models";

const objectId = Schema.Types.ObjectId;
const readOptions = { autoCreate: false, autoIndex: false };
const Orders = model(
  "OrderProjection",
  new Schema(
    {
      store: objectId,
      user: objectId,
      status: String,
      createdAt: Date,
      total: Number,
      lines: [{ product: objectId, warehouse: objectId }],
    },
    readOptions,
  ),
  "orders",
);
export function purchased(user: Types.ObjectId, product: Types.ObjectId) {
  return Orders.exists({ user, "lines.product": product, status: "DELIVERED" });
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
