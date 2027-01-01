import { z } from "zod";
import { paths, id, address, timestamps } from "../../platform/http";

const amount = z.int().nonnegative();
const line = z.object({
  itemId: id,
  variant: id,
  product: id,
  name: z.string(),
  sku: z.string(),
  label: z.string(),
  unitPrice: amount,
  quantity: z.int(),
  taxBps: amount,
  tax: amount,
  discount: amount,
  image: z.string().optional(),
});
const group = z.object({
  store: id,
  storeName: z.string(),
  couponCode: z.string().optional(),
  lines: z.array(line),
  subtotal: amount,
  discount: amount,
  tax: amount,
  shipping: amount,
  total: amount,
});
const totals = z.object({
  version: amount,
  currency: z.literal("INR"),
  stores: z.array(group),
  total: amount,
});
const cart = totals.extend({
  items: z.array(z.object({ id, variantId: id, quantity: z.int() })),
});
const destination = z.object({ ...address, ...timestamps, id, user: id });
const quote = totals.extend({
  shippingOption: z.literal("STANDARD"),
  fingerprint: z.string(),
  providers: z.array(z.literal("local")),
});
const placement = z.object({
  checkoutId: id,
  orderIds: z.array(id),
  total: amount,
  currency: z.string(),
  expiresAt: z.iso.datetime(),
});
const payment = z.object({
  ...timestamps,
  id,
  user: id,
  checkout: id,
  provider: z.string(),
  merchantRef: z.string(),
  providerRef: z.string().optional(),
  amount,
  currency: z.string(),
  status: z.enum(["INITIATED", "CAPTURED", "FAILED"]),
  refundable: amount,
  refunded: amount,
  refundStatus: z.string(),
  capturedAt: z.iso.datetime().optional(),
  checkoutStatus: z.enum(["PENDING", "PAID", "CANCELLED"]),
  expiresAt: z.iso.datetime(),
});
function describe(
  method: string,
  path: string,
  name: string,
  status: number,
  data?: z.ZodType,
) {
  const operation = paths[path][method] as {
    operationId: string;
    responses: Record<string, unknown>;
  };
  operation.operationId = name;
  delete operation.responses["2XX"];
  operation.responses[status] = data
    ? {
        description: "Success",
        content: {
          "application/json": {
            schema: z.toJSONSchema(
              z.object({
                data,
                meta: z.object({
                  requestId: z.uuid(),
                  nextCursor: z.string().nullable().optional(),
                }),
              }),
            ),
          },
        },
      }
    : { description: "No content" };
}
export function describeCheckout() {
  describe("get", "/cart", "readCart", 200, cart);
  describe("delete", "/cart", "clearCart", 204);
  describe("post", "/cart/items", "addItem", 201, cart);
  describe("patch", "/cart/items/{itemId}", "updateItem", 200, cart);
  describe("delete", "/cart/items/{itemId}", "removeItem", 204);
  describe("post", "/cart/coupon", "applyCoupon", 200, cart);
  describe("delete", "/cart/coupon", "removeCoupon", 204);
  describe(
    "get",
    "/users/me/addresses",
    "listAddresses",
    200,
    z.array(destination),
  );
  describe("post", "/users/me/addresses", "saveAddress", 201, destination);
  describe("post", "/checkout/preview", "previewCheckout", 200, quote);
  describe("post", "/orders", "placeOrder", 201, placement);
  describe(
    "post",
    "/payments/initiate",
    "startPayment",
    202,
    z.object({ paymentId: id, merchantRef: z.string(), status: z.string() }),
  );
  describe("get", "/payments/{id}", "readPayment", 200, payment);
}
