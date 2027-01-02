import { z } from "zod";
import { id, address, timestamps } from "../../platform/http";
import { describe } from "../../platform/contract";
import { profile } from "../auth/contract";
import { productSchema } from "../catalog/routes";
import { cart, destination, line } from "../orders/contract";
import { statuses } from "../orders/models";
import { returnStates } from "../returns/models";
import { reviewStates } from "../reviews/model";

const owned = z.object({ id, user: id, ...timestamps });
const session = owned.extend({
  device: z.string(),
  expiresAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullish(),
});
const item = productSchema.omit({ variants: true });
const notification = owned.extend({
  key: z.string(),
  message: z.string(),
  readAt: z.iso.datetime().nullish(),
});
const review = owned.extend({
  product: id,
  rating: z.int().min(1).max(5),
  body: z.string(),
  status: z.enum(reviewStates),
});
const amount = z.int().nonnegative();
export const order = owned.extend({
  store: id,
  checkout: id,
  status: z.enum(statuses),
  currency: z.literal("INR"),
  lines: z.array(line.omit({ itemId: true, image: true })),
  address: z.object(address),
  couponCode: z.string().optional(),
  subtotal: amount,
  discount: amount,
  shipping: amount,
  tax: amount,
  total: amount,
  deliveredAt: z.iso.datetime().optional(),
  cancelReason: z.string().optional(),
});
export const shipment = z.object({
  id,
  ...timestamps,
  order: id,
  store: id,
  provider: z.string(),
  tracking: z.string(),
  status: z.enum(["SHIPPED", "IN_TRANSIT", "DELIVERED"]),
  eventAt: z.iso.datetime(),
});
export const request = owned.extend({
  order: id,
  store: id,
  reason: z.string(),
  status: z.enum(returnStates),
});

export function describeAccount() {
  function account(
    method: string,
    path: string,
    name: string,
    status: number,
    data?: z.ZodType,
  ) {
    describe(method, path, name, status, data, "customer");
  }
  account("get", "/users/me", "getProfile", 200, profile);
  account("patch", "/users/me", "updateProfile", 200, profile);
  account("get", "/users/me/sessions", "getSessions", 200, z.array(session));
  account("delete", "/users/me/sessions/{id}", "revokeSession", 204);
  account(
    "patch",
    "/users/me/addresses/{id}",
    "updateAddress",
    200,
    destination,
  );
  account("delete", "/users/me/addresses/{id}", "deleteAddress", 204);
  account("get", "/wishlist", "getWishlist", 200, z.array(item));
  account(
    "post",
    "/wishlist/items",
    "saveWish",
    201,
    owned.extend({ product: id }),
  );
  account("delete", "/wishlist/items/{productId}", "deleteWish", 204);
  account(
    "get",
    "/notifications",
    "getNotifications",
    200,
    z.array(notification),
  );
  account(
    "patch",
    "/notifications/{id}/read",
    "readNotification",
    200,
    notification,
  );
  account(
    "patch",
    "/notifications/read-all",
    "readAll",
    200,
    z.object({ modifiedCount: amount }),
  );
  account("get", "/orders", "getOrders", 200, z.array(order));
  account(
    "get",
    "/orders/{id}",
    "getOrder",
    200,
    order.extend({
      invoiceAvailable: z.boolean(),
      canReturn: z.boolean(),
      returnId: id.optional(),
    }),
  );
  account("get", "/orders/{id}/tracking", "getTracking", 200, shipment);
  account(
    "get",
    "/orders/{id}/invoice",
    "getInvoice",
    200,
    order.extend({ paymentReference: z.string() }),
  );
  account(
    "post",
    "/orders/{id}/cancel",
    "cancelOrder",
    200,
    z.object({
      orderIds: z.array(id),
      refundStatus: z.enum(["PENDING", "NOT_REQUIRED"]),
    }),
  );
  account("post", "/orders/{id}/reorder", "reorder", 200, cart);
  account("post", "/orders/{id}/returns", "requestReturn", 201, request);
  account("get", "/returns", "getReturns", 200, z.array(request));
  account(
    "get",
    "/returns/{id}",
    "getReturn",
    200,
    request.extend({
      refundStatus: z.enum(["NOT_REQUESTED", "PENDING", "SETTLED", "FAILED"]),
    }),
  );
  account(
    "get",
    "/users/me/reviews",
    "getMyReviews",
    200,
    z.array(review.extend({ productName: z.string().optional() })),
  );
  account(
    "get",
    "/products/{id}/reviews",
    "getProductReviews",
    200,
    z.array(review),
  );
  account("post", "/products/{id}/reviews", "postReview", 201, review);
  account("patch", "/reviews/{id}", "updateReview", 200, review);
  account("delete", "/reviews/{id}", "deleteReview", 204);
}
