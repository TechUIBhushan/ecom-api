import { model, Schema } from "mongoose";
import { options, reference, text, user } from "../../platform/schema";

export const returnStates = [
  "REQUESTED",
  "APPROVED",
  "REJECTED",
  "RECEIVED",
] as const;
export const returnWindow = 7 * 24 * 60 * 60 * 1000;
export function withinReturnWindow(order: {
  status: string;
  deliveredAt?: Date | null;
}) {
  return (
    order.status === "DELIVERED" &&
    !!order.deliveredAt &&
    order.deliveredAt.getTime() + returnWindow > Date.now()
  );
}
const schema = new Schema(
  {
    order: reference("Order"),
    user,
    store: reference("Store"),
    reason: text(500),
    status: { type: String, enum: returnStates, required: true },
  },
  options,
);
schema.index({ order: 1 }, { unique: true });
schema.index({ user: 1, createdAt: -1, _id: -1 });
schema.index({ store: 1, createdAt: -1, _id: -1 });
schema.index({ store: 1, status: 1, createdAt: -1, _id: -1 });
export const ReturnRequest = model("ReturnRequest", schema);
