import { model, Schema } from "mongoose";
import {
  options,
  reference,
  removed,
  text,
  activeUnique,
  money,
} from "../../platform/schema";
import { slugPattern } from "../stores/models";

function taxonomy(name: string) {
  const schema = new Schema(
    { name: text(), slug: { ...text(), match: slugPattern }, ...removed },
    options,
  );
  schema.index({ slug: 1 }, activeUnique);
  return model(name, schema);
}
export const Category = taxonomy("Category");
export const Brand = taxonomy("Brand");
const image = new Schema(
  {
    url: {
      ...text(2048),
      match:
        /^(https:\/\/|\/api\/v1\/media\/(item-\d+\.webp|products\/[a-f0-9]{24})$)/,
    },
    alt: { type: String, maxlength: 200 },
  },
  { strict: "throw" },
);
const productSchema = new Schema(
  {
    store: reference("Store"),
    category: reference("Category"),
    brand: reference("Brand"),
    name: text(),
    description: text(4000),
    taxBps: { ...money, max: 10000 },
    images: {
      type: [image],
      validate: (images: unknown[]) => images.length <= 10,
    },
    ...removed,
  },
  options,
);
productSchema.index({ name: "text", description: "text" });
productSchema.index({ store: 1, deletedAt: 1, createdAt: -1, _id: -1 });
productSchema.index({ deletedAt: 1, name: 1, _id: 1 });
productSchema.index({ category: 1, brand: 1, deletedAt: 1 });
productSchema.index({ brand: 1, deletedAt: 1 });
export const Product = model("Product", productSchema);
export const ProductImage = model(
  "ProductImage",
  new Schema({
    product: reference("Product"),
    store: reference("Store"),
    bytes: { type: Buffer, required: true },
  }).index({ product: 1 }),
);

const variantSchema = new Schema(
  {
    store: reference("Store"),
    product: reference("Product"),
    sku: text(),
    label: text(),
    price: money,
    ...removed,
  },
  options,
);
variantSchema.index({ store: 1, sku: 1 }, activeUnique);
variantSchema.index({ product: 1, deletedAt: 1 });
export const Variant = model("Variant", variantSchema);
