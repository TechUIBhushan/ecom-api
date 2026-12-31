import { model, Schema } from "mongoose";
import {
  activeUnique,
  money,
  options,
  reference,
  removed,
  text,
  user,
} from "../../platform/schema";

export const storeStates = ["PENDING", "ACTIVE", "SUSPENDED"] as const;
export const staffRoles = ["MANAGER", "CLERK"] as const;
export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const storeSchema = new Schema(
  {
    owner: user,
    name: text(),
    slug: { ...text(), match: slugPattern },
    status: {
      type: String,
      enum: storeStates,
      required: true,
      default: "PENDING",
    },
    shippingFee: money,
    ...removed,
  },
  options,
);
storeSchema.index({ slug: 1 }, activeUnique);
storeSchema.index({ owner: 1, deletedAt: 1 });
storeSchema.index({ status: 1, deletedAt: 1, createdAt: -1, _id: -1 });
export const Store = model("Store", storeSchema);
const staffSchema = new Schema(
  {
    store: reference("Store"),
    user,
    role: { type: String, enum: staffRoles, required: true },
    ...removed,
  },
  options,
);
staffSchema.index({ store: 1, user: 1 }, activeUnique);
staffSchema.index({ user: 1, deletedAt: 1 });
export const Staff = model("Staff", staffSchema);
