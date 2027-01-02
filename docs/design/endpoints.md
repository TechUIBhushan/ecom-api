# HTTP contract · /api/v1

JSON over HTTPS. All paths below are relative to the base. Braces indicate required path parameters, IDs are ObjectId strings, timestamps are ISO 8601 UTC. Use bearer JWTs except for public, challenge, refresh and provider calls. All money is integer paise, rates are integer basis points.

## Reading the tables

* Public includes anonymous callers. Self requires an active session and scopes data to its owner. Buyer requires verified Self. Staff includes owner, manager and clerk for that store. Manager includes owner. Owner is the store creator. Admin requires the named global permission. Provider requires a configured provider name, timestamp and valid signature on raw bytes.
* Requests list exact JSON keys. A trailing ? marks optional fields. PATCH accepts a nonempty subset when marked partial. GET parameters are query strings. A dash means empty. Key means a required Idempotency-Key header of 1–128 characters. Read-only fields are forbidden in requests.
* Responses use `{"data":{"id":"…"},"meta":{"requestId":"…"}}` or `{"error":{"code":"OUT_OF_STOCK","message":"Insufficient stock","fields":[]},"meta":{"requestId":"…"}}`. All 204 responses have empty bodies. A model name denotes its safe projection from [the collection design](collections.md), with id replacing _id. Never expose credential material, internal version keys, encrypted fields or private staff/account data. Public users expose id and name. Product detail includes active variants. Order detail includes snapshots. Lists return data arrays.
* List accepts limit (1–100, default 20), opaque cursor, sort (createdAt or -createdAt, default descending) and indicated filters. Tie-break on id in the same direction. Bind cursor to filters, tenant and ordering. Return meta.nextCursor or null. Product q uses text search, name sorting is also supported. Date ranges use inclusive from and exclusive to.
* Common failures apply to **every** row as relevant. 400 malformed JSON, path, query or missing key. 401 invalid credentials, session or signature. 403 missing permission or verification. 404 missing, deleted or out-of-scope resource. 409 stale version, uniqueness, invalid transition or key reuse with different input. 413 oversized payload. 415 wrong content type. 422 DTO or business validation. 429 rate limit. 500 unexpected failure. 503 dependency unavailable. Last column adds likely route-specific errors. Duplicate webhook deliveries return success.
* AddressInput = recipient, phone, line1, line2?, city, region, postalCode, country. ProductInput = name, description, brandId, categoryId, taxBps. VariantInput = sku, label, price. CouponInput = code, discountBps, startsAt, endsAt. CartLine = variantId, quantity. Credentials = accessToken, expiresAt, sessionId, user (id, name, email, roles, permissions). CartView includes version, items, coupon and current totals. Quote includes store breakdowns, currency, total, version and fingerprint. Placement includes checkoutId, orderIds, total, currency and expiresAt. JobReceipt includes operationId and status. Reports use the requested date range, optional storeId where listed, and never expose customer PII.

## Auth

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| POST | `/auth/register` | Public | name, email, password | 201 User | 409 email taken |
| POST | `/auth/login` | Public | email, password | 200 Credentials or 202 challengeToken | 401 invalid login |
| POST | `/auth/logout` | Self | — | 204 | 401 revoked |
| POST | `/auth/logout-all` | Self | — | 204 | 401 revoked |
| POST | `/auth/refresh-token` | Refresh holder | __Host-refresh cookie and X-XSRF-TOKEN matching __Host-xsrf cookie | 200 Credentials | 401 reused or expired, 403 invalid CSRF |
| POST | `/auth/verify-email` | Public | token, password | 200 verified | 422 invalid token |
| POST | `/auth/resend-verification` | Public | email | 202 accepted | 429 throttled |
| POST | `/auth/forgot-password` | Public | email | 202 accepted | 429 throttled |
| POST | `/auth/reset-password` | Public | token, newPassword | 204 | 422 invalid token |
| PUT | `/auth/change-password` | Self | currentPassword, newPassword | 204 | 401 wrong password |
| POST | `/auth/2fa/enable` | Self | password | 201 one-time provisioning URI | 409 enabled |
| POST | `/auth/2fa/verify` | Self or login challenge | code, challengeToken? (login only) | 200 enabled or Credentials | 401 invalid code |
| DELETE | `/auth/2fa` | Self | password, code | 204 | 401 invalid proof |

## Profile and addresses

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/users/me` | Self | — | 200 User | 404 removed |
| PATCH | `/users/me` | Self | name | 200 User | 422 invalid name |
| DELETE | `/users/me` | Self | password, code? (if enrolled) | 204 | 409 open orders or store ownership |
| GET | `/users/me/sessions` | Self | List | 200 Session list | 400 cursor |
| DELETE | `/users/me/sessions/{id}` | Self | — | 204 | 404 session |
| GET | `/users/me/addresses` | Self | List | 200 Address list | 400 cursor |
| POST | `/users/me/addresses` | Self | AddressInput | 201 Address | 422 address |
| GET | `/users/me/addresses/{id}` | Self | — | 200 Address | 404 address |
| PATCH | `/users/me/addresses/{id}` | Self | partial AddressInput | 200 Address | 422 address |
| DELETE | `/users/me/addresses/{id}` | Self | — | 204 | 404 address |

## Stores

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| POST | `/stores` | Buyer | name, slug, shippingFee | 201 Store | 409 slug |
| GET | `/stores` | Public | List, slug? | 200 active Store list | 400 filter |
| GET | `/users/me/stores` | Self | List, storeId? | 200 owned and staffed stores with role | 400 filter |
| GET | `/stores/{storeId}` | Public | — | 200 active Store | 404 inactive |
| PATCH | `/stores/{storeId}` | Owner | partial name, slug, shippingFee | 200 Store | 409 slug |
| DELETE | `/stores/{storeId}` | Owner | — | 204 | 409 open obligations |
| GET | `/stores/{storeId}/staff` | Owner | List, role? | 200 Staff list | 400 role |
| POST | `/stores/{storeId}/staff` | Owner | userId, role | 201 Staff | 409 member exists |
| PATCH | `/stores/{storeId}/staff/{userId}` | Owner | role | 200 Staff | 422 invalid role |
| DELETE | `/stores/{storeId}/staff/{userId}` | Owner | — | 204 | 404 membership |
| GET | `/stores/{storeId}/dashboard` | Manager | from, to | 200 orders, netSales, lowStockCount | 422 range |

## Category

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/categories` | Public | List, slug? | 200 Category list | 400 filter |
| POST | `/categories` | Admin catalog.write | name, slug | 201 Category | 409 slug |
| GET | `/categories/{id}` | Public | — | 200 Category | 404 missing |
| PATCH | `/categories/{id}` | Admin catalog.write | partial name, slug | 200 Category | 409 slug |
| DELETE | `/categories/{id}` | Admin catalog.write | — | 204 | 409 referenced |

## Brand

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/brands` | Public | List, slug? | 200 Brand list | 400 filter |
| POST | `/brands` | Admin catalog.write | name, slug | 201 Brand | 409 slug |
| GET | `/brands/{id}` | Public | — | 200 Brand | 404 missing |
| PATCH | `/brands/{id}` | Admin catalog.write | partial name, slug | 200 Brand | 409 slug |
| DELETE | `/brands/{id}` | Admin catalog.write | — | 204 | 409 referenced |

## Products

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/products` | Public | List, q?, storeId?, categoryId?, brandId? | 200 Product list | 400 filter |
| GET | `/products/{id}` | Public | — | 200 Product detail | 404 unavailable |
| GET | `/stores/{storeId}/products` | Staff | List, q?, categoryId?, brandId? | 200 Product list | 400 filter |
| POST | `/stores/{storeId}/products` | Manager | ProductInput | 201 Product | 422 taxonomy |
| PATCH | `/stores/{storeId}/products/{id}` | Manager | partial ProductInput | 200 Product | 422 taxonomy |
| DELETE | `/stores/{storeId}/products/{id}` | Manager | — | 204 | 409 stock exists |
| POST | `/stores/{storeId}/products/{id}/variants` | Manager | VariantInput | 201 Variant | 409 SKU |
| PATCH | `/stores/{storeId}/products/{id}/variants/{variantId}` | Manager | partial VariantInput | 200 Variant | 409 SKU |
| DELETE | `/stores/{storeId}/products/{id}/variants/{variantId}` | Manager | — | 204 | 409 stock exists |
| POST | `/stores/{storeId}/products/{id}/images` | Manager | url, alt? | 201 image with id | 422 limit or URL |
| POST | `/stores/{storeId}/products/{id}/images/upload` | Manager | content (base64), alt | 201 image with id and URL | 413 size, 422 invalid image |
| GET | `/media/products/{id}` | Public | — | 200 WebP image | 404 unknown or unpublished |
| DELETE | `/stores/{storeId}/products/{id}/images/{imageId}` | Manager | — | 204 | 404 image |

## Inventory

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/stores/{storeId}/warehouses` | Staff | List | 200 Warehouse list | 400 cursor |
| POST | `/stores/{storeId}/warehouses` | Manager | name, AddressInput | 201 Warehouse | 409 name |
| PATCH | `/stores/{storeId}/warehouses/{id}` | Manager | partial name, AddressInput | 200 Warehouse | 409 name |
| DELETE | `/stores/{storeId}/warehouses/{id}` | Manager | — | 204 | 409 stock or obligations |
| GET | `/stores/{storeId}/inventory` | Staff | List, warehouseId? | 200 Balance list | 404 warehouse |
| POST | `/stores/{storeId}/inventory/adjustments` | Manager | warehouseId, variantId, delta, reason, source? (available or inspection) | 201 Movement | 409 insufficient units |
| POST | `/stores/{storeId}/inventory/transfers` | Manager | fromWarehouseId, toWarehouseId, variantId, quantity | 201 paired movements | 409 insufficient units |
| GET | `/stores/{storeId}/inventory/movements` | Staff | List, warehouseId?, variantId?, kind? | 200 Movement list | 400 filter |
| GET | `/stores/{storeId}/inventory/low-stock` | Staff | List, warehouseId? | 200 Balance list | 404 warehouse |
| GET | `/stores/{storeId}/inventory/{variantId}` | Staff | List, warehouseId? | 200 Balance list | 404 variant |
| PATCH | `/stores/{storeId}/inventory/{variantId}` | Manager | warehouseId, threshold | 200 Balance | 422 threshold |

## Cart and wishlist

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/cart` | Self | — | 200 CartView | 409 unavailable line |
| DELETE | `/cart` | Self | — | 204 | 409 concurrent edit |
| POST | `/cart/items` | Self | CartLine | 201 CartView | 422 quantity or size |
| PATCH | `/cart/items/{itemId}` | Self | quantity | 200 CartView | 404 item |
| DELETE | `/cart/items/{itemId}` | Self | — | 204 | 404 item |
| POST | `/cart/coupon` | Self | storeId, code | 200 CartView | 422 ineligible |
| DELETE | `/cart/coupon` | Self | — | 204 | 409 concurrent edit |
| POST | `/cart/merge` | Self | items (guest CartLine array), version | 200 combined CartView | 409 stale cart |
| GET | `/wishlist` | Self | List | 200 Product list | 400 cursor |
| POST | `/wishlist/items` | Self | productId | 201 Wish | 409 duplicate |
| DELETE | `/wishlist/items/{productId}` | Self | — | 204 | 404 wish |

## Checkout and customer orders

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| POST | `/checkout/preview` | Buyer | addressId, shippingOption | 200 Quote | 409 stock or cart |
| GET | `/checkout/shipping-options` | Buyer | addressId | 200 options with per-store fees | 422 unsupported destination |
| POST | `/orders` | Buyer | Key, addressId, shippingOption, version, fingerprint | 201 Placement | 409 price, stock or version |
| GET | `/orders` | Self | List, status?, checkoutId? | 200 Order list | 400 filter |
| GET | `/orders/{id}` | Self | — | 200 Order detail with invoiceAvailable, canReturn and optional returnId | 404 order |
| POST | `/orders/{id}/cancel` | Self | Key, reason | 200 cancelled order IDs and refund status | 409 already packed or terminal |
| GET | `/orders/{id}/tracking` | Self | — | 200 Shipment | 404 no shipment |
| GET | `/orders/{id}/invoice` | Self | — | 200 JSON invoice with order totals and payment reference | 409 unpaid |
| POST | `/orders/{id}/reorder` | Self | version | 200 CartView at current prices | 409 unavailable or stale cart |

## Store orders and shipping

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/stores/{storeId}/orders` | Staff | List, status?, from?, to? | 200 Order list | 400 range |
| GET | `/stores/{storeId}/orders/{id}` | Staff | — | 200 Order detail | 404 order |
| PATCH | `/stores/{storeId}/orders/{id}/status` | Staff | status (PACKED) | 200 Order | 409 unconfirmed |
| POST | `/stores/{storeId}/orders/{id}/shipments` | Staff | provider, tracking | 201 Shipment | 409 unpacked or duplicate |
| PATCH | `/stores/{storeId}/shipments/{id}` | Staff | status (IN_TRANSIT or DELIVERED) | 200 Shipment | 409 transition |

## Payments, returns and refunds

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| POST | `/payments/initiate` | Buyer | Key, checkoutId, provider | 202 paymentId, merchantRef, status | 409 expired or initiated |
| POST | `/payments/verify` | Buyer | Key, paymentId, providerRef | 200 Payment | 409 mismatch or pending |
| GET | `/payments/{id}` | Self | — | 200 Payment with provider action if available | 404 payment |
| POST | `/webhooks/payments/{provider}` | Provider | eventId, type, merchantRef, providerRef, amount, currency, occurredAt | 200 acknowledged | 409 mismatch |
| POST | `/webhooks/shipping/{provider}` | Provider | eventId, tracking, status, occurredAt | 200 acknowledged | 404 shipment |
| POST | `/orders/{id}/returns` | Self | reason | 201 ReturnRequest | 409 ineligible or duplicate |
| GET | `/returns` | Self | List, status? | 200 ReturnRequest list | 400 status |
| GET | `/returns/{id}` | Self | — | 200 ReturnRequest with refund status | 404 return |
| GET | `/stores/{storeId}/returns` | Staff | List, status? | 200 ReturnRequest list | 400 status |
| PATCH | `/stores/{storeId}/returns/{id}` | Manager | status (APPROVED, REJECTED or RECEIVED) | 200 ReturnRequest | 409 transition |
| POST | `/stores/{storeId}/returns/{id}/refund` | Manager | Key | 202 JobReceipt with refundId | 409 not received or refunded |

## Coupons and reviews

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/stores/{storeId}/coupons` | Manager | List, code? | 200 Coupon list | 400 filter |
| POST | `/stores/{storeId}/coupons` | Manager | CouponInput | 201 Coupon | 409 code |
| PATCH | `/stores/{storeId}/coupons/{id}` | Manager | partial CouponInput | 200 Coupon | 422 dates |
| DELETE | `/stores/{storeId}/coupons/{id}` | Manager | — | 204 | 404 coupon |
| GET | `/users/me/reviews` | Self | List | 200 Own reviews including hidden reviews and product names | 400 cursor |
| GET | `/products/{id}/reviews` | Public | List, rating? | 200 visible Review list | 400 rating |
| POST | `/products/{id}/reviews` | Buyer with delivered or returned purchase | rating, body | 201 Review | 409 duplicate |
| PATCH | `/reviews/{id}` | Self | partial rating, body | 200 Review | 422 rating |
| DELETE | `/reviews/{id}` | Self | — | 204 | 404 review |

## Notifications

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/notifications` | Self | List, unread? | 200 Notification list | 400 filter |
| PATCH | `/notifications/{id}/read` | Self | — | 200 Notification | 404 notification |
| PATCH | `/notifications/read-all` | Self | — | 200 modifiedCount | 401 session |

## Admin

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/admin/users` | Admin users.read | List, status?, email? | 200 User list | 400 filter |
| GET | `/admin/users/{id}` | Admin users.read | — | 200 User | 404 user |
| PATCH | `/admin/users/{id}/status` | Admin users.write | status (ACTIVE or SUSPENDED) | 200 User | 409 last admin |
| PATCH | `/admin/users/{id}/roles` | Admin access.write | roleIds | 200 User | 409 last admin |
| GET | `/admin/roles` | Admin access.read | List | 200 Role list | 400 cursor |
| POST | `/admin/roles` | Admin access.write | name, permissionIds | 201 Role | 409 name |
| PATCH | `/admin/roles/{id}` | Admin access.write | partial name, permissionIds | 200 Role | 409 last admin |
| DELETE | `/admin/roles/{id}` | Admin access.write | — | 204 | 409 assigned |
| GET | `/admin/permissions` | Admin access.read | List | 200 Permission list | 400 cursor |
| GET | `/admin/stores` | Admin stores.read | List, status? | 200 Store list | 400 status |
| PATCH | `/admin/stores/{id}/status` | Admin stores.write | status (ACTIVE or SUSPENDED) | 200 Store | 409 transition |
| GET | `/admin/orders` | Admin orders.read | List, storeId?, status?, from?, to? | 200 Order list | 400 filter |
| PATCH | `/admin/reviews/{id}/status` | Admin reviews.write | status (VISIBLE or HIDDEN) | 200 Review | 404 review |
| GET | `/admin/reports/sales` | Admin reports.read | from, to, storeId? | 200 captured, refunded, net | 422 range |
| GET | `/admin/reports/inventory` | Admin reports.read | storeId?, warehouseId? | 200 current available, reserved, inspection, lowStockCount | 404 warehouse |
| GET | `/admin/reports/customers` | Admin reports.read | from, to | 200 registrations, uniqueBuyers, repeatBuyers | 422 range |
| GET | `/admin/audit-logs` | Admin audit.read | List, actorId?, storeId?, action?, from?, to? | 200 Audit list | 400 filter |

## System

| Method | Path | Access | Request | Success | Additional errors |
|---|---|---|---|---|---|
| GET | `/health` | Public | — | 200 status UP | 503 shutting down |
| GET | `/ready` | Public | — | 200 status READY | 503 dependency unavailable |
