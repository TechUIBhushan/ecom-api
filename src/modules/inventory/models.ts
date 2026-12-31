import { model, Schema } from "mongoose";
import {
  activeUnique,
  addressFields,
  options,
  reference,
  removed,
  text,
  user,
} from "../../platform/schema";

const warehouseSchema = new Schema(
  {
    store: reference("Store"),
    name: text(),
    ...addressFields,
    ...removed,
  },
  options,
);
warehouseSchema.index({ store: 1, name: 1 }, activeUnique);
warehouseSchema.index({ store: 1, deletedAt: 1, createdAt: -1, _id: -1 });
export const Warehouse = model("Warehouse", warehouseSchema);

const key = {
  store: reference("Store"),
  warehouse: reference("Warehouse"),
  variant: reference("Variant"),
};
const integer = {
  type: Number,
  required: true,
  validate: Number.isSafeInteger,
} as const;
const counter = { ...integer, min: 0, default: 0 };
const balanceSchema = new Schema(
  {
    ...key,
    available: counter,
    reserved: counter,
    inspection: counter,
    threshold: counter,
    ...removed,
  },
  options,
);
balanceSchema.index({ store: 1, variant: 1, warehouse: 1 }, { unique: true });
balanceSchema.index({ store: 1, warehouse: 1, available: 1 });
balanceSchema.index({ store: 1, deletedAt: 1, createdAt: -1, _id: -1 });
export const Balance = model("Balance", balanceSchema);
export const lowStock = {
  deletedAt: null,
  $expr: { $lte: ["$available", "$threshold"] },
};

export const kinds = [
  "ADJUST",
  "TRANSFER_IN",
  "TRANSFER_OUT",
  "RESERVE",
  "RELEASE",
  "DISPATCH",
  "RETURN",
  "INSPECT",
] as const;
const movementSchema = new Schema(
  {
    ...key,
    operation: text(),
    actor: { ...user, required: false },
    kind: { type: String, enum: kinds, required: true },
    availableDelta: integer,
    reservedDelta: integer,
    inspectionDelta: integer,
    reason: text(300),
  },
  options,
);
movementSchema.index(
  { store: 1, operation: 1, variant: 1, kind: 1 },
  { unique: true },
);
movementSchema.index({ store: 1, createdAt: -1, _id: -1 });
movementSchema.index({ store: 1, variant: 1, createdAt: -1, _id: -1 });
movementSchema.index({ store: 1, warehouse: 1, createdAt: -1, _id: -1 });
export const Movement = model("Movement", movementSchema);
