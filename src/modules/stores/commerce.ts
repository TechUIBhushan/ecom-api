import { model, Schema, Types } from "mongoose";

// Read projections share collection names with checkout and inventory.
// Writes and indexes belong to the respective domain models.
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
      lines: [{ product: objectId }],
    },
    readOptions,
  ),
  "orders",
);
const Balances = model(
  "BalanceProjection",
  new Schema(
    {
      store: objectId,
      variant: objectId,
      available: Number,
      reserved: Number,
      inspection: Number,
      threshold: Number,
    },
    readOptions,
  ),
  "balances",
);

export function purchased(user: Types.ObjectId, product: Types.ObjectId) {
  return Orders.exists({ user, "lines.product": product, status: "DELIVERED" });
}
export function hasStock(store: Types.ObjectId, variants?: Types.ObjectId[]) {
  return Balances.exists({
    store,
    ...(variants && { variant: { $in: variants } }),
    $or: [
      { available: { $gt: 0 } },
      { reserved: { $gt: 0 } },
      { inspection: { $gt: 0 } },
    ],
  });
}
export function hasOpenOrders(store: Types.ObjectId) {
  return Orders.exists({
    store,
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
  const lowStockCount = await Balances.countDocuments({
    store,
    $expr: { $lte: ["$available", "$threshold"] },
  });
  return {
    orders: summary?.orders ?? 0,
    netSales: summary?.netSales ?? 0,
    lowStockCount,
  };
}
