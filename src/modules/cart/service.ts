import { Types } from "mongoose";
import { User } from "../../platform/models";
import { ApiError } from "../../platform/errors";
import { Basket, Cart } from "./models";
import { priceCart } from "./pricing";

export async function readCart(user: Types.ObjectId) {
  return (await Cart.findOne({ user })) ?? new Cart({ user });
}
export async function editCart(user: Types.ObjectId, version?: number) {
  // Serialize first creation across sessions as well as edits of an existing cart.
  await User.updateOne(
    { _id: user },
    { $inc: { __v: 1 } },
    { timestamps: false },
  );
  const cart = await readCart(user);
  if (version !== undefined && version !== cart.version)
    throw new ApiError(409, "STALE_CART");
  return cart;
}
export async function saveCart(cart: Basket) {
  cart.version++;
  await cart.save();
}
export async function cartView(cart: Basket, checkStock = false) {
  const quote = await priceCart(cart, checkStock);
  return {
    ...quote,
    items: quote.stores.flatMap((group) =>
      group.lines.map(({ itemId, variant, quantity }) => ({
        id: itemId,
        variantId: variant,
        quantity,
      })),
    ),
  };
}
export async function addItems(
  user: Types.ObjectId,
  items: { variantId: string; quantity: number }[],
  version?: number,
  checkStock = false,
) {
  const cart = await editCart(user, version);
  for (const { variantId, quantity } of items) {
    const item = cart.items.find((row) => row.variant.equals(variantId));
    if (item) item.quantity += quantity;
    else cart.items.push({ variant: new Types.ObjectId(variantId), quantity });
  }
  await saveCart(cart);
  return cartView(cart, checkStock);
}
export function clear(cart: Basket) {
  cart.items.splice(0);
  cart.coupon = undefined;
  return saveCart(cart);
}
