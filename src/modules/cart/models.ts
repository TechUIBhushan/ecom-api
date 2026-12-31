import { model, Schema } from "mongoose";
import {
  activeUnique,
  date,
  money,
  options,
  reference,
  removed,
  text,
  user,
} from "../../platform/schema";

const couponSchema = new Schema(
  {
    store: reference("Store"),
    code: { ...text(40), uppercase: true },
    discountBps: { ...money, min: 1, max: 10000 },
    startsAt: date,
    endsAt: date,
    ...removed,
  },
  options,
);
couponSchema.index({ store: 1, code: 1 }, activeUnique);
couponSchema.index({ store: 1, deletedAt: 1, createdAt: -1, _id: -1 });
export const Coupon = model("Coupon", couponSchema);

export const quantity = { ...money, min: 1, max: 999 };
const item = new Schema(
  { variant: reference("Variant"), quantity },
  { strict: "throw" },
);
const cartSchema = new Schema(
  {
    user,
    version: { ...money, default: 0 },
    items: {
      type: [item],
      validate: (items: { variant: unknown }[]) =>
        items.length <= 100 &&
        new Set(items.map((row) => String(row.variant))).size === items.length,
    },
    coupon: { ...reference("Coupon"), required: false },
  },
  options,
);
cartSchema.index({ user: 1 }, { unique: true });
export const Cart = model("Cart", cartSchema);
export type Basket = InstanceType<typeof Cart>;

const wishSchema = new Schema({ user, product: reference("Product") }, options);
wishSchema.index({ user: 1, product: 1 }, { unique: true });
wishSchema.index({ user: 1, createdAt: -1, _id: -1 });
export const Wish = model("Wish", wishSchema);
