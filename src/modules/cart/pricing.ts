import { Types } from "mongoose";
import { ApiError } from "../../platform/errors";
import { Product, Variant } from "../catalog/models";
import { Store } from "../stores/models";
import { Balance } from "../inventory/models";
import { Basket, Coupon } from "./models";

type Id = Types.ObjectId;
type Line = {
  itemId: Id;
  variant: Id;
  product: Id;
  name: string;
  sku: string;
  label: string;
  unitPrice: number;
  quantity: number;
  taxBps: number;
  image?: string;
};
const scale = 10000n;
const round = (scaled: bigint) => (scaled + 5000n) / scale;
function amount(value: bigint) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new ApiError(422, "AMOUNT_OUT_OF_RANGE");
  return result;
}

export function priceLines(
  items: Line[],
  discountBps: number,
  shipping: number,
) {
  const rows = items.map((item) => {
    const gross = BigInt(item.quantity) * BigInt(item.unitPrice);
    const scaled = gross * BigInt(discountBps);
    return {
      item,
      gross,
      discount: scaled / scale,
      remainder: Number(scaled % scale),
    };
  });
  const subtotal = rows.reduce((sum, row) => sum + row.gross, 0n);
  const discount = round(subtotal * BigInt(discountBps));
  const extra = discount - rows.reduce((sum, row) => sum + row.discount, 0n);
  // Allocate rounding units without changing the cart's display order.
  const ranked = [...rows].sort(
    (a, b) =>
      b.remainder - a.remainder ||
      String(a.item.variant).localeCompare(String(b.item.variant)),
  );
  for (const row of ranked.slice(0, Number(extra))) row.discount++;
  let tax = 0n;
  const lines = rows.map(({ item, gross, discount }) => {
    const lineTax = round((gross - discount) * BigInt(item.taxBps));
    tax += lineTax;
    return { ...item, discount: amount(discount), tax: amount(lineTax) };
  });
  return {
    lines,
    subtotal: amount(subtotal),
    discount: amount(discount),
    tax: amount(tax),
    shipping,
    total: amount(subtotal - discount + tax + BigInt(shipping)),
  };
}

export async function priceCart(cart: Basket, checkStock = false) {
  const variants = await Variant.find({
    _id: { $in: cart.items.map((item) => item.variant) },
    deletedAt: null,
  }).lean();
  const products = await Product.find({
    _id: { $in: variants.map((row) => row.product) },
    deletedAt: null,
  })
    .select("name taxBps store images")
    .lean();
  const stores = await Store.find({
    _id: { $in: variants.map((row) => row.store) },
    status: "ACTIVE",
    deletedAt: null,
  })
    .sort({ _id: 1 })
    .lean();
  const grouped = new Map<string, Line[]>();
  const unavailable: string[] = [];
  for (const item of cart.items) {
    const variant = variants.find((row) => row._id.equals(item.variant));
    const product = products.find((row) => row._id.equals(variant?.product));
    if (
      !variant ||
      !product ||
      !product.store.equals(variant.store) ||
      !stores.some((store) => store._id.equals(variant.store))
    ) {
      unavailable.push(String(item._id));
      continue;
    }
    if (
      checkStock &&
      !(await Balance.exists({
        store: variant.store,
        variant: item.variant,
        deletedAt: null,
        available: { $gte: item.quantity },
      }))
    )
      throw new ApiError(409, "INSUFFICIENT_STOCK");
    const key = String(variant.store);
    const lines = grouped.get(key) ?? [];
    lines.push({
      itemId: item._id,
      variant: item.variant,
      quantity: item.quantity,
      product: product._id,
      name: product.name,
      image: product.images[0]?.url,
      sku: variant.sku,
      label: variant.label,
      unitPrice: variant.price,
      taxBps: product.taxBps,
    });
    grouped.set(key, lines);
  }
  if (unavailable.length)
    throw new ApiError(409, "UNAVAILABLE_LINE", unavailable);
  const now = new Date();
  const coupon = cart.coupon
    ? await Coupon.findOne({
        _id: cart.coupon,
        deletedAt: null,
        startsAt: { $lte: now },
        endsAt: { $gt: now },
      }).lean()
    : null;
  if (cart.coupon && (!coupon || !grouped.has(String(coupon.store))))
    throw new ApiError(409, "COUPON_UNAVAILABLE");
  const groups = stores.map((store) => {
    const eligible = coupon?.store.equals(store._id) ? coupon : null;
    return {
      store: store._id,
      storeName: store.name,
      couponCode: eligible?.code,
      ...priceLines(
        grouped.get(String(store._id))!,
        eligible?.discountBps ?? 0,
        store.shippingFee,
      ),
    };
  });
  const total = amount(
    groups.reduce((sum, row) => sum + BigInt(row.total), 0n),
  );
  return {
    version: cart.version,
    currency: "INR" as const,
    stores: groups,
    total,
  };
}
