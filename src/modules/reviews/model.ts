import { Schema, model } from "mongoose";
import {
  options,
  activeUnique,
  reference,
  removed,
  text,
  user,
} from "../../platform/schema";

export const reviewStates = ["VISIBLE", "HIDDEN"] as const;
const reviewSchema = new Schema(
  {
    product: reference("Product"),
    user,
    rating: {
      type: Number,
      min: 1,
      max: 5,
      required: true,
      validate: Number.isInteger,
    },
    body: text(2000),
    status: {
      type: String,
      required: true,
      enum: reviewStates,
      default: "VISIBLE",
    },
    ...removed,
  },
  options,
);
reviewSchema.index({ user: 1, product: 1 }, activeUnique);
reviewSchema.index({ user: 1, deletedAt: 1, createdAt: -1, _id: -1 });
reviewSchema.index({ user: 1, product: 1, createdAt: -1, _id: -1 });
reviewSchema.index({
  product: 1,
  status: 1,
  deletedAt: 1,
  createdAt: -1,
  _id: -1,
});
export const Review = model("Review", reviewSchema);
