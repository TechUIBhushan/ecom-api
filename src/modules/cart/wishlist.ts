import { z } from "zod";
import { Types } from "mongoose";
import { route, pagination, id, empty } from "../../platform/http";
import { ApiError } from "../../platform/errors";
import { page, view } from "../../platform/page";
import { productView, publishedProduct, RecordView } from "../catalog/list";
import { Product } from "../catalog/models";
import { Store } from "../stores/models";
import { Wish } from "./models";

route(
  "get",
  "/wishlist",
  "self",
  z.strictObject(pagination),
  async (input, { account, res }) => {
    const rows = await page(
      input,
      res,
      "wishlist:" + account.id,
      (where, sort, limit) =>
        Wish.aggregate<{
          _id: Types.ObjectId;
          createdAt: Date;
          item: RecordView;
        }>([
          { $match: { user: account._id, ...where } },
          { $sort: sort },
          {
            $lookup: {
              from: Product.collection.name,
              localField: "product",
              foreignField: "_id",
              as: "item",
            },
          },
          { $unwind: "$item" },
          { $match: { "item.deletedAt": null } },
          {
            $lookup: {
              from: Store.collection.name,
              localField: "item.store",
              foreignField: "_id",
              as: "shop",
            },
          },
          { $match: { "shop.status": "ACTIVE", "shop.deletedAt": null } },
          { $limit: limit },
        ]),
    );
    return { status: 200, data: rows.map((row) => productView(row.item)) };
  },
);
route(
  "post",
  "/wishlist/items",
  "self",
  z.strictObject({ productId: id }),
  async (input, { account }) => {
    const product = await publishedProduct(input.productId);
    const wish = await Wish.create({ user: account._id, product: product._id });
    return { status: 201, data: view(wish.toObject()) };
  },
);
route(
  "delete",
  "/wishlist/items/:productId",
  "self",
  empty,
  async (_, { account, req }) => {
    const result = await Wish.deleteOne({
      user: account._id,
      product: req.params.productId,
    });
    if (!result.deletedCount) throw new ApiError(404, "WISH_NOT_FOUND");
    return { status: 204 };
  },
);
