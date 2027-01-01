import { z } from "zod";
import { field, empty, pagination, partial, route } from "../../platform/http";
import { page, view } from "../../platform/page";
import { ApiError, requireValue } from "../../platform/errors";
import { Product } from "../catalog/models";
import { publishedProduct } from "../catalog/list";
import { purchased } from "../stores/commerce";
import { Review, reviewStates } from "./model";

route(
  "get",
  "/users/me/reviews",
  "self",
  z.strictObject(pagination),
  async (query, { account, res }) => {
    const rows = await page(
      query,
      res,
      "my-reviews:" + account.id,
      (where, sort, limit) =>
        Review.find({ ...where, user: account._id, deletedAt: null })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    const products = await Product.find({
      _id: { $in: rows.map((row) => row.product) },
    })
      .select("name")
      .lean();
    const names = new Map(
      products.map((item) => [String(item._id), item.name]),
    );
    return {
      status: 200,
      data: rows.map((row) => ({
        ...view(row),
        productName: names.get(String(row.product)),
      })),
    };
  },
);

const fields = { rating: z.int().min(1).max(5), body: field(2000) };
const path = "/products/:id/reviews";
const filters = z.strictObject({
  ...pagination,
  rating: z.coerce.number().int().min(1).max(5).optional(),
});
route("get", path, "public", filters, async (query, { resourceId, res }) => {
  const product = await publishedProduct(resourceId);
  const rows = await page(
    query,
    res,
    "reviews:" + product.id,
    (where, sort, limit) =>
      Review.find({
        ...where,
        product: product._id,
        status: "VISIBLE",
        deletedAt: null,
        ...(query.rating && { rating: query.rating }),
      })
        .sort(sort)
        .limit(limit)
        .lean(),
  );
  return { status: 200, data: rows.map(view) };
});
route(
  "post",
  path,
  "self",
  z.strictObject(fields),
  async (input, { account, resourceId }) => {
    const product = await publishedProduct(resourceId);
    if (!(await purchased(account._id, product._id)))
      throw new ApiError(403, "PURCHASE_REQUIRED");
    // Replacing a soft-deleted review must preserve its moderation decision.
    const previous = await Review.findOne({
      user: account._id,
      product: product._id,
    })
      .sort({ createdAt: -1, _id: -1 })
      .select("status deletedAt")
      .lean();
    if (previous && !previous.deletedAt)
      throw new ApiError(409, "REVIEW_EXISTS");
    const review = await Review.create({
      status: previous?.status ?? "VISIBLE",
      ...input,
      user: account._id,
      product: product._id,
    });
    return { status: 201, data: view(review.toObject()) };
  },
);
route(
  "patch",
  "/reviews/:id",
  "self",
  partial(fields),
  async (input, { account, resourceId }) => {
    const review = await Review.findOneAndUpdate(
      { _id: resourceId, user: account._id, deletedAt: null },
      { $set: input },
      { returnDocument: "after" },
    ).lean();
    return { status: 200, data: view(requireValue(review)) };
  },
);
route(
  "delete",
  "/reviews/:id",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    requireValue(
      await Review.findOneAndUpdate(
        { _id: resourceId, user: account._id, deletedAt: null },
        { deletedAt: new Date() },
      ),
    );
    return { status: 204 };
  },
);
route(
  "patch",
  "/admin/reviews/:id/status",
  "reviews.write",
  z.strictObject({ status: z.enum(reviewStates) }),
  async (input, { resourceId }) => {
    const review = await Review.findOneAndUpdate(
      { _id: resourceId, deletedAt: null },
      { $set: input },
      { returnDocument: "after" },
    ).lean();
    return { status: 200, data: view(requireValue(review)) };
  },
);
