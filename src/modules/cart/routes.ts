import { z } from "zod";
import { route, empty, id, field } from "../../platform/http";
import { ApiError } from "../../platform/errors";
import { Coupon, quantity as quantityBounds } from "./models";
import {
  addItems,
  editCart,
  readCart,
  clear,
  saveCart,
  cartView,
} from "./service";
import { Variant } from "../catalog/models";
const quantity = z.int().min(quantityBounds.min).max(quantityBounds.max);
const line = z.strictObject({ variantId: id, quantity });
route("get", "/cart", "self", empty, async (_, { account }) => ({
  status: 200,
  data: await cartView(await readCart(account._id)),
}));
route("delete", "/cart", "self", empty, async (_, { account }) => {
  await clear(await editCart(account._id));
  return { status: 204 };
});
route("post", "/cart/items", "self", line, async (input, { account }) => ({
  status: 201,
  data: await addItems(account._id, [input]),
}));
route(
  "post",
  "/cart/merge",
  "self",
  z.strictObject({
    items: z.array(line).min(1).max(100),
    version: z.int().nonnegative(),
  }),
  async (input, { account }) => ({
    status: 200,
    data: await addItems(account._id, input.items, input.version),
  }),
);
route(
  "patch",
  "/cart/items/:itemId",
  "self",
  z.strictObject({ quantity }),
  async (input, { account, req }) => {
    const cart = await editCart(account._id);
    const item = cart.items.id(String(req.params.itemId));
    if (!item) throw new ApiError(404, "ITEM_NOT_FOUND");
    item.quantity = input.quantity;
    await saveCart(cart);
    return { status: 200, data: await cartView(cart) };
  },
);
route(
  "delete",
  "/cart/items/:itemId",
  "self",
  empty,
  async (_, { account, req }) => {
    const cart = await editCart(account._id);
    const item = cart.items.id(String(req.params.itemId));
    if (!item) throw new ApiError(404, "ITEM_NOT_FOUND");
    item.deleteOne();
    if (cart.coupon) {
      const coupon = await Coupon.findById(cart.coupon);
      if (
        !coupon ||
        !(await Variant.exists({
          _id: { $in: cart.items.map((row) => row.variant) },
          store: coupon.store,
          deletedAt: null,
        }))
      )
        cart.coupon = undefined;
    }
    await saveCart(cart);
    return { status: 204 };
  },
);
route(
  "post",
  "/cart/coupon",
  "self",
  z.strictObject({ storeId: id, code: field(40) }),
  async (input, { account }) => {
    const cart = await editCart(account._id);
    const now = new Date();
    const coupon = await Coupon.findOne({
      store: input.storeId,
      code: input.code.toUpperCase(),
      deletedAt: null,
      startsAt: { $lte: now },
      endsAt: { $gt: now },
    });
    if (
      !coupon ||
      !(await Variant.exists({
        _id: { $in: cart.items.map((row) => row.variant) },
        store: input.storeId,
        deletedAt: null,
      }))
    )
      throw new ApiError(422, "INELIGIBLE_COUPON");
    cart.coupon = coupon._id;
    await saveCart(cart);
    return { status: 200, data: await cartView(cart) };
  },
);
route("delete", "/cart/coupon", "self", empty, async (_, { account }) => {
  const cart = await editCart(account._id);
  cart.coupon = undefined;
  await saveCart(cart);
  return { status: 204 };
});
