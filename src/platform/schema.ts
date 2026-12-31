import { Schema } from "mongoose";
export const options = {
  timestamps: true,
  strict: "throw",
  optimisticConcurrency: true,
} as const;
export const user = {
  type: Schema.Types.ObjectId,
  ref: "User",
  required: true,
} as const;
export const date = { type: Date, required: true } as const;
export const text = (maxlength = 120) =>
  ({ type: String, required: true, trim: true, maxlength }) as const;
export const secret = { type: String, select: false } as const;
export const removed = { deletedAt: { type: Date, default: null } };

export const activeUnique = {
  unique: true,
  partialFilterExpression: { deletedAt: null },
} as const;
export const money = {
  type: Number,
  required: true,
  min: 0,
  validate: Number.isSafeInteger,
} as const;
export const reference = (ref: string) =>
  ({ type: Schema.Types.ObjectId, ref, required: true }) as const;

export const addressFields = {
  recipient: text(),
  phone: text(24),
  line1: text(200),
  line2: { type: String, maxlength: 200 },
  city: text(),
  region: text(),
  postalCode: text(16),
  country: { ...text(2), match: /^[A-Z]{2}$/ },
};
