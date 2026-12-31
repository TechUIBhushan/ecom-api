import { randomUUID } from "node:crypto";
import { Types, ClientSession } from "mongoose";
import { ApiError } from "../../platform/errors";
import { view } from "../../platform/page";
import { Variant } from "../catalog/models";
import { Store } from "../stores/models";
import { Balance, Movement, Warehouse, kinds } from "./models";

type Id = Types.ObjectId;
type StockKey = { store: Id; variant: Id; warehouse: Id };
type Event = {
  operation: string;
  actor?: Id;
  reason: string;
  kind: (typeof kinds)[number];
};
type Change = { available: number; reserved: number; inspection: number };

export async function checkVariant(store: Id, variant: Id) {
  if (!(await Variant.exists({ _id: variant, store, deletedAt: null })))
    throw new ApiError(404, "VARIANT_NOT_FOUND");
}
export async function checkWarehouse(store: Id, warehouse: Id) {
  if (!(await Warehouse.exists({ _id: warehouse, store, deletedAt: null })))
    throw new ApiError(404, "WAREHOUSE_NOT_FOUND");
}

// Store authorization serializes manager writes against catalog and warehouse retirement.
export async function ensureBalance(key: StockKey, threshold?: number) {
  await checkVariant(key.store, key.variant);
  await checkWarehouse(key.store, key.warehouse);
  return Balance.findOneAndUpdate(
    { ...key, deletedAt: null },
    threshold === undefined ? { $setOnInsert: key } : { $set: { threshold } },
    { upsert: true, returnDocument: "after" },
  ).lean();
}

async function record(
  key: StockKey,
  event: Event,
  change: Change,
  session?: ClientSession,
) {
  const movement = new Movement({
    ...key,
    ...event,
    availableDelta: change.available,
    reservedDelta: change.reserved,
    inspectionDelta: change.inspection,
  });
  await movement.save(session ? { session } : {});
  return view(movement.toObject());
}

// All calls run in the enclosing command transaction. $inc bypasses Mongoose validators.
async function changeStock(
  key: StockKey,
  event: Event,
  change: Change,
  session?: ClientSession,
) {
  const balance = await Balance.findOneAndUpdate(
    {
      ...key,
      deletedAt: null,
      available: { $gte: Math.max(0, -change.available) },
      inspection: { $gte: Math.max(0, -change.inspection) },
      reserved: { $gte: Math.max(0, -change.reserved) },
    },
    { $inc: change },
    { returnDocument: "after", ...(session && { session }) },
  );
  if (!balance) throw new ApiError(409, "INSUFFICIENT_STOCK");
  if (
    !Number.isSafeInteger(
      balance.available + balance.reserved + balance.inspection,
    )
  )
    throw new ApiError(409, "STOCK_LIMIT");
  return record(key, event, change, session);
}

export async function adjust(
  key: StockKey,
  actor: Id,
  delta: number,
  reason: string,
  source: "available" | "inspection",
) {
  await ensureBalance(key);
  // Inspection approvals move units to available. Negative decisions discard units.
  const inspect = source === "inspection";
  return changeStock(
    key,
    {
      actor,
      operation: randomUUID(),
      kind: inspect ? "INSPECT" : "ADJUST",
      reason,
    },
    {
      available: inspect ? Math.max(delta, 0) : delta,
      inspection: inspect ? -Math.abs(delta) : 0,
      reserved: 0,
    },
  );
}

export async function transfer(
  from: StockKey,
  toWarehouse: Id,
  actor: Id,
  quantity: number,
) {
  const to = { ...from, warehouse: toWarehouse };
  await ensureBalance(to);
  await checkWarehouse(from.store, from.warehouse);
  const event = {
    actor,
    operation: randomUUID(),
    reason: "Warehouse transfer",
  };
  const debit = await changeStock(
    from,
    { ...event, kind: "TRANSFER_OUT" },
    { available: -quantity, reserved: 0, inspection: 0 },
  );
  const credit = await changeStock(
    to,
    { ...event, kind: "TRANSFER_IN" },
    { available: quantity, reserved: 0, inspection: 0 },
  );
  return [debit, credit];
}

// Checkout supplies one operation ID per order and combines duplicate variant lines.
export async function reserve(
  session: ClientSession,
  store: Id,
  variant: Id,
  quantity: number,
  operation: string,
) {
  if (!session.inTransaction())
    throw new Error("Reservation requires a transaction");
  if (!Number.isSafeInteger(quantity) || quantity <= 0)
    throw new ApiError(422, "INVALID_QUANTITY");
  const active = await Store.findOneAndUpdate(
    { _id: store, status: "ACTIVE", deletedAt: null },
    { $inc: { __v: 1 } },
    { session, timestamps: false },
  );
  if (!active) throw new ApiError(409, "STORE_UNAVAILABLE");
  const balance = await Balance.findOneAndUpdate(
    { store, variant, deletedAt: null, available: { $gte: quantity } },
    { $inc: { available: -quantity, reserved: quantity } },
    { sort: { warehouse: 1 }, session },
  );
  if (!balance) throw new ApiError(409, "INSUFFICIENT_STOCK");
  const warehouse = balance.warehouse;
  await record(
    { store, warehouse, variant },
    { operation, kind: "RESERVE", reason: "Checkout hold" },
    { available: -quantity, reserved: quantity, inspection: 0 },
    session,
  );
  return warehouse;
}

export async function release(
  session: ClientSession,
  store: Id,
  variant: Id,
  operation: string,
) {
  if (!session.inTransaction())
    throw new Error("Release requires a transaction");
  const hold = await Movement.findOne({
    store,
    variant,
    operation,
    kind: "RESERVE",
  }).session(session);
  if (!hold) throw new ApiError(409, "RESERVATION_NOT_FOUND");
  // The unique movement index also rejects concurrent duplicate releases.
  const quantity = hold.reservedDelta;
  return changeStock(
    { store, variant, warehouse: hold.warehouse },
    { operation, kind: "RELEASE", reason: "Checkout release" },
    { available: quantity, reserved: -quantity, inspection: 0 },
    session,
  );
}

export async function dispatch(
  session: ClientSession,
  key: StockKey,
  quantity: number,
  operation: string,
  actor: Id,
) {
  if (!session.inTransaction())
    throw new Error("Dispatch requires a transaction");
  if (!Number.isSafeInteger(quantity) || quantity <= 0)
    throw new ApiError(422, "INVALID_QUANTITY");
  return changeStock(
    key,
    { operation, actor, kind: "DISPATCH", reason: "Shipment dispatched" },
    { available: 0, reserved: -quantity, inspection: 0 },
    session,
  );
}

export async function receiveReturn(
  session: ClientSession,
  key: StockKey,
  quantity: number,
  operation: string,
  actor: Id,
) {
  if (!session.inTransaction())
    throw new Error("Return receipt requires a transaction");
  return changeStock(
    key,
    {
      operation,
      actor,
      kind: "RETURN",
      reason: "Return received for inspection",
    },
    { available: 0, reserved: 0, inspection: quantity },
    session,
  );
}
