import { Types } from "mongoose";
import { Response } from "express";
import { z } from "zod";
import { id, field, pagination } from "../../platform/http";
import { page, view } from "../../platform/page";
import { ApiError } from "../../platform/errors";
import { Balance } from "../inventory/models";
import { Store } from "../stores/models";
import { Product, Variant } from "./models";

export const filters = {
  ...pagination,
  sort: z
    .enum(["createdAt", "-createdAt", "name", "-name"])
    .default("-createdAt"),
  cursor: z.string().max(1024).optional(),
  q: field(100).optional(),
  categoryId: id.optional(),
  brandId: id.optional(),
};
export const publicList = z.strictObject({
  ...filters,
  storeId: id.optional(),
});
export type RecordView = import("mongoose").InferSchemaType<
  typeof Product.schema
> & {
  _id: Types.ObjectId;
};
export function productView(product: RecordView) {
  return {
    ...view(product),
    images: product.images.map(({ _id, url, alt }) => ({ id: _id, url, alt })),
  };
}
export async function withVariants(products: RecordView[]) {
  if (!products.length) return [];
  const rows = await Variant.find({
    $or: products.map((item) => ({ store: item.store, product: item._id })),
    deletedAt: null,
  })
    .sort({ sku: 1 })
    .lean();
  const stocked = new Set(
    (
      await Balance.distinct("variant", {
        variant: { $in: rows.map((row) => row._id) },
        deletedAt: null,
        available: { $gt: 0 },
      })
    ).map(String),
  );
  const grouped = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = String(row.product);
    const variants = grouped.get(key);
    if (variants) variants.push(row);
    else grouped.set(key, [row]);
  }
  return products.map((product) => ({
    ...productView(product),
    variants: (grouped.get(String(product._id)) ?? []).map((row) => ({
      ...view(row),
      inStock: stocked.has(String(row._id)),
    })),
  }));
}

export async function listProducts(
  query: z.output<typeof publicList>,
  res: Response,
  staffStore?: Types.ObjectId,
) {
  const store =
    staffStore ??
    (query.storeId ? new Types.ObjectId(query.storeId) : undefined);
  const match = {
    deletedAt: null,
    ...(store && { store }),
    ...(query.brandId && { brand: new Types.ObjectId(query.brandId) }),
    ...(query.categoryId && { category: new Types.ObjectId(query.categoryId) }),
    ...(query.q && { $text: { $search: query.q } }),
  };
  const scope = staffStore ? "staff-products:" + staffStore : "products";
  const rows = await page(query, res, scope, (where, sort, limit) =>
    Product.aggregate<RecordView>([
      { $match: { ...match, ...where } },
      { $sort: sort },
      ...(!staffStore
        ? [
            {
              $lookup: {
                from: Store.collection.name,
                localField: "store",
                foreignField: "_id",
                pipeline: [
                  { $match: { deletedAt: null, status: "ACTIVE" } },
                  { $project: { _id: 1 } },
                ],
                as: "published",
              },
            },
            { $match: { "published.0": { $exists: true } } },
            { $unset: "published" },
          ]
        : []),
      { $limit: limit },
    ]),
  );
  return {
    status: 200,
    data: await withVariants(rows),
  };
}

export async function publishedProduct(productId?: string) {
  const product = await Product.findOne({ _id: productId, deletedAt: null });
  if (
    !product ||
    !(await Store.exists({
      _id: product.store,
      status: "ACTIVE",
      deletedAt: null,
    }))
  )
    throw new ApiError(404, "PRODUCT_NOT_FOUND");
  return product;
}
