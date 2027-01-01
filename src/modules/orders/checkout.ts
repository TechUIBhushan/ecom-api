import { localEnabled } from "../../adapters/signature";
import { ClientSession, Types } from "mongoose";
import { z } from "zod";
import { route, id } from "../../platform/http";
import { ApiError, requireValue } from "../../platform/errors";
import { Address } from "../../platform/models";
import { digest } from "../../platform/secrets";
import { readCart, clear } from "../cart/service";
import { Basket, quantity } from "../cart/models";
import { priceCart } from "../cart/pricing";
import { reserve } from "../inventory/stock";
import { Checkout, Order, notify } from "./models";

// Placement runs after runOnce serializes writes by buyer. An overdue hold
// still counts until cancellation and stock release commit together.
async function checkHoldLimit(cart: Basket) {
  const variants = cart.items.map((item) => item.variant);
  const match = { "lines.variant": { $in: variants } };
  const held = await Order.aggregate<{ _id: Types.ObjectId; units: number }>([
    { $match: { user: cart.user, status: "PENDING", ...match } },
    { $unwind: "$lines" },
    { $match: match },
    { $group: { _id: "$lines.variant", units: { $sum: "$lines.quantity" } } },
  ]);
  for (const row of held) {
    const requested = cart.items.find((item) => item.variant.equals(row._id));
    if (requested && requested.quantity + row.units > quantity.max)
      throw new ApiError(409, "UNPAID_HOLD_LIMIT");
  }
}

async function quote(user: Types.ObjectId, addressId: string, placing = false) {
  const cart = await readCart(user);
  if (!cart.items.length) throw new ApiError(409, "EMPTY_CART");
  const filter = { _id: addressId, user, deletedAt: null };
  const row = placing
    ? await Address.findOneAndUpdate(
        filter,
        { $inc: { __v: 1 } },
        { timestamps: false },
      ).lean()
    : await Address.findOne(filter).lean();
  if (!row) throw new ApiError(404, "ADDRESS_NOT_FOUND");
  const {
    _id,
    __v,
    createdAt,
    updatedAt,
    user: owner,
    deletedAt,
    ...address
  } = row;
  await checkHoldLimit(cart);
  const prices = await priceCart(cart, !placing);
  if (prices.stores.length > 10) throw new ApiError(422, "TOO_MANY_STORES");
  const fingerprint = digest(JSON.stringify([user, _id, address, prices]));
  return {
    cart,
    address,
    preview: { ...prices, shippingOption: "STANDARD", fingerprint },
  };
}
const fields = { addressId: id, shippingOption: z.literal("STANDARD") };
route(
  "get",
  "/checkout/shipping-options",
  "self",
  z.strictObject({ addressId: id }),
  async (input, { account }) => {
    const { preview } = await quote(account._id, input.addressId);
    return {
      status: 200,
      data: [
        {
          shippingOption: preview.shippingOption,
          currency: preview.currency,
          stores: preview.stores.map((group) => ({
            storeId: group.store,
            fee: group.shipping,
          })),
        },
      ],
    };
  },
);
route(
  "post",
  "/checkout/preview",
  "self",
  z.strictObject(fields),
  async (input, { account }) => {
    const { preview } = await quote(account._id, input.addressId);
    return {
      status: 200,
      data: { ...preview, providers: localEnabled() ? ["local"] : [] },
    };
  },
);

async function place(
  session: ClientSession,
  user: Types.ObjectId,
  input: { addressId: string; version: number; fingerprint: string },
) {
  const { cart, address, preview } = await quote(user, input.addressId, true);
  if (
    preview.version !== input.version ||
    preview.fingerprint !== input.fingerprint
  )
    throw new ApiError(409, "STALE_PREVIEW");
  const checkout = await Checkout.create({
    user,
    total: preview.total,
    status: "PENDING",
    expiresAt: new Date(Date.now() + 15 * 60_000),
  });
  const orderIds: Types.ObjectId[] = [];
  for (const { lines, storeName, ...group } of preview.stores) {
    const orderId = new Types.ObjectId();
    const snapshots = [];
    for (const { itemId, image, ...line } of lines) {
      const warehouse = await reserve(
        session,
        group.store,
        line.variant,
        line.quantity,
        String(orderId),
      );
      snapshots.push({ ...line, warehouse });
    }
    const order = await Order.create({
      ...group,
      user,
      _id: orderId,
      checkout: checkout._id,
      lines: snapshots,
      address,
      status: "PENDING",
    });
    await notify(order);
    orderIds.push(orderId);
  }
  await clear(cart);
  return {
    checkoutId: checkout._id,
    orderIds,
    total: checkout.total,
    currency: checkout.currency,
    expiresAt: checkout.expiresAt,
  };
}
route(
  "post",
  "/orders",
  "self",
  z.strictObject({
    ...fields,
    version: z.int().nonnegative(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  async (input, { account, transaction }) => ({
    status: 201,
    data: await place(requireValue(transaction, 500), account._id, input),
  }),
  true,
);
