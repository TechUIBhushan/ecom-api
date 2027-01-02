# ecom-api

Express and TypeScript API for multi-store checkout, inventory, payments, returns and reporting. All 135 operations use the `/api/v1` base path.

[Architecture and transaction rules](docs/design/architecture.md) · [Collection design, ER diagram and indexes](docs/design/collections.md) · [Endpoint table with permissions and errors](docs/design/endpoints.md)

## Local setup with Node.js on the host

Use Node.js 24, npm and Docker Compose. Start from a fresh checkout. The command below creates a local environment once. Keep the same keys across restarts so queued email and enrolled TOTP secrets remain readable.

```sh
npm ci
docker compose up -d
docker compose ps
node <<'JS'
const fs = require('node:fs')
const crypto = require('node:crypto')
const template = fs.readFileSync('.env.example', 'utf8')
const contents = template.replace(/^(JWT_SECRET|DATA_KEY|LOCAL_PROVIDER_KEY)=$/gm,
  (_, key) => key + '=' + crypto.randomBytes(32).toString('hex'))
fs.writeFileSync('.env', contents, { flag: 'wx', mode: 0o600 })
JS
npm run build
npm start
```

Wait for MongoDB to report healthy before starting Node. Compose initializes a persistent single-member rs0 and binds development services to loopback. Node connects directly to the published member. In a second terminal run `npm run worker` for SMTP delivery, checkout expiry and payment and refund dispatch. Open [Mailpit](http://localhost:8025) for local verification and reset tokens. The [Swagger UI](http://localhost:3000/docs/) and [OpenAPI document](http://localhost:3000/openapi.json) are generated from route registration and request validators. Stop Node processes with Ctrl+C and use `docker compose down` to stop dependencies.

To bootstrap an administrator, run these commands in Bash after building. Choose a fresh email and a password of 12–128 characters. Repeating the seed synchronizes permission definitions and preserves existing administrator credentials. The seed rejects an existing ordinary account.

```bash
read -r -p "Administrator email " ADMIN_EMAIL
read -rs -p "Administrator password " ADMIN_PASSWORD
ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" npm run seed
unset ADMIN_PASSWORD ADMIN_EMAIL
```

## Run the full stack with Docker Compose

Generate the environment file once using the Node snippet above. If the API and worker are running on the host, stop both before switching. Use the `app` profile to build a shared non-root image and start both processes alongside MongoDB, Redis and Mailpit.

```sh
docker compose --profile app up -d --build --wait
curl -fsS http://127.0.0.1:3000/api/v1/ready
```

For container seeding, read the same administrator values as above in Bash and run the following in place of the host seed command.

```sh
export ADMIN_EMAIL ADMIN_PASSWORD
docker compose exec -e ADMIN_EMAIL -e ADMIN_PASSWORD -e SEED_CATALOG=true api npm run seed
unset ADMIN_EMAIL ADMIN_PASSWORD
```

Run the simulator and retry commands below inside the API container by prefixing them with `docker compose exec api`. Stop the stack with `docker compose --profile app down`. The MongoDB volume persists across restarts.

The Compose profile uses development mode for the signed simulator. The standalone image defaults to production mode. Supply runtime connection URLs and independent keys, start the API with the default command and start a second container with `node dist/worker.js`. Use TLS, authenticated services, redundant replica members, backups and a real SMTP provider for production. Live payment and carrier adapters remain integration work.

## Authentication and authorization

1. POST `/api/v1/auth/register` with name, email and password. POST the emailed token and your registration password as JSON to `/api/v1/auth/verify-email`.
2. POST email and password to `/api/v1/auth/login`. Send the accessToken in the Authorization header as Bearer. When login returns 202, POST challengeToken and the six-digit authenticator code to `/api/v1/auth/2fa/verify` instead to obtain credentials.
3. Access JWTs last up to 15 minutes. Each session expires after 30 days. The browser receives a Secure, HttpOnly, SameSite=Strict `__Host-refresh` cookie. POST an empty body to `/api/v1/auth/refresh-token` with the readable `__Host-xsrf` cookie value in X-XSRF-TOKEN. Both cookies rotate on success. Use HTTPS or localhost and the same-origin proxy. Set WEB_ORIGIN to the frontend origin for email links and credentialed CORS. Serialize refresh calls per session. Reusing a consumed refresh credential revokes that session.
4. To enroll, POST password with bearer auth to `/api/v1/auth/2fa/enable`. Import the returned URI into an authenticator and POST code with bearer auth to the verification endpoint within ten minutes. Enrollment, removal and password changes require a fresh login afterward. Verification tokens last one day, reset tokens 30 minutes and login challenges five minutes.
5. Global permissions are loaded from current roles for each admin request. Only verified users can exercise them. Treat access.write as an administrative grant because it allows editing and assigning permissions. The protected Administrator role must retain a verified active member. Customers get self-service access without a global role.

List routes accept limit (1–100), sort (createdAt or -createdAt) and a signed cursor from meta.nextCursor. Keep the same filters when paging. Admin user lists support status and exact normalized email. Successful responses carry data and meta.requestId, except empty 204 responses. Errors carry error.code, error.message, error.fields and meta.requestId.

## Stores and catalog

For local sample data, add `SEED_CATALOG=true` to the administrator seed command. New sample stores include a notebook priced at 24,900 paise and 20 units at the Main warehouse. Repeating the command preserves the existing store. To inspect it, query `GET /api/v1/products?q=notebook` and fetch the returned product ID under `/api/v1/products/{id}`.

1. A verified user creates a store with `POST /stores` using name, lowercase hyphenated slug and nonnegative shippingFee in paise. The owner can invite verified users by userId as MANAGER or CLERK and change or revoke their membership. An account with a live store cannot be deleted.
2. Owners and managers can prepare products before approval. Clerks can list the catalog. Staff lists include live variants and their IDs even before approval. Global administrators use stores.write to PATCH `/admin/stores/{id}/status` with ACTIVE or SUSPENDED. Public reads require ACTIVE. Suspension disables store writes. Archive products before deleting a store.
3. Users with catalog.write maintain categories and brands. To create a product POST name, description, brandId, categoryId and integer taxBps (0–10000) to `/stores/{storeId}/products`. Add variants with sku, label and integer price in paise. Each product embeds up to ten HTTPS image references. Variants, staff and reviews use separate collections. Live SKUs are unique within a store.
4. Search public products with q, storeId, categoryId and brandId. Product lists also support name and -name sorting. Store-scoped paths derive the store from the URL. Soft deletion preserves history, and products with available, reserved or inspection units cannot be retired.
5. A delivered or returned order containing the product qualifies its buyer for one active review. Public reads filter hidden reviews. Authors can edit rating and body. Replacement reviews inherit the previous moderation decision, including after deletion. Only reviews.write can change visibility.
6. Owners and managers can request `/stores/{storeId}/dashboard` with UTC from (inclusive) and to (exclusive) timestamps. orders counts all orders created in the range. netSales sums confirmed through delivered order totals in paise, excluding cancelled and returned orders. lowStockCount counts current warehouse balances at or below threshold. Inventory writes update low-stock counts immediately.

## Inventory

Under `/api/v1/stores/{storeId}`, staff can read inventory. Owners and managers can also write. Suspended stores reject writes.

* Create a warehouse with `POST /warehouses` using a name and the same fields as a profile address. Names are unique among active warehouses in a store. Stock or open orders block deletion.
* Set a reorder point with `PATCH /inventory/{variantId}` using warehouseId and threshold. This initializes an absent balance at zero. List balances with `GET /inventory` or `GET /inventory/{variantId}`. Filter by warehouseId. The low-stock list at `GET /inventory/low-stock` includes balances where available is at or below threshold.
* Send warehouseId, variantId, a signed nonzero integer delta and reason to `POST /inventory/adjustments`. The default source is available. With source set to inspection, a positive delta approves inspected units for sale and a negative delta discards them. Both consume inspection stock.
* Send fromWarehouseId, toWarehouseId, variantId and a positive integer quantity to `POST /inventory/transfers`. The debit, credit and paired movements share one transaction. `GET /inventory/movements` accepts warehouseId, variantId and kind and retains history after retirement.

The inventory module stores one balance per store, variant and warehouse. Checkout callers pass a transaction session to `reserve` and `release`. A reservation selects the first warehouse by ID with enough available units for the entire line. The operation ID identifies one order with one line per variant. Unique movement keys prevent duplicate releases from consuming another hold.

## Cart and checkout

1. Add a variant with `POST /cart/items` using variantId and quantity. Each cart holds up to 100 distinct variants, with up to 999 units each. Merge guest items via `POST /cart/merge` using the version from `GET /cart`. A stale version returns 409. If a saved variant becomes unavailable, `GET /cart` returns 409 with code `UNAVAILABLE_LINE` and the affected cart item IDs in `error.fields`. Remove each via `DELETE /cart/items/{itemId}` to keep the remaining items. The wishlist stores product IDs independently.
2. Owners and managers create store coupons at `/stores/{storeId}/coupons` with code, discountBps and UTC startsAt and endsAt timestamps. Apply one coupon to the cart using storeId and code at `POST /cart/coupon`. The server rounds the store discount half up and assigns remaining paise by largest fractional share, breaking ties by variant ID. Tax rounds half up per discounted line.
3. Get standard delivery fees via `GET /checkout/shipping-options?addressId=...`. Send addressId and shippingOption set to `STANDARD` to `POST /checkout/preview`. Shipping is charged once per store. A checkout can include up to 10 stores. A buyer can hold at most 999 units of each variant across all unpaid checkouts. Shipping options, preview and placement return 409 `UNPAID_HOLD_LIMIT` if the cart would exceed that quantity. Units stop counting when payment confirms the order or cancellation releases the hold, including timeout processing.
4. Send those same fields plus the returned version and fingerprint to `POST /orders` with a unique `Idempotency-Key` header (1–128 characters). Reuse the same key and payload on retry. A changed quote or conflicting key returns 409. Placement atomically clears the cart, reserves each line in one warehouse and creates one pending order per store. Use checkoutId to filter `GET /orders`.
5. Unpaid cancellation at `POST /orders/{id}/cancel` requires a reason and an `Idempotency-Key`. It releases the entire checkout. The worker scans every 30 seconds for pending checkouts past their 15-minute deadline. A confirmed order can be cancelled separately until packing, which allocates its refund against the captured payment.
6. Store staff pack confirmed orders, create one shipment with provider and tracking, and update it to IN_TRANSIT or DELIVERED. Dispatch consumes reserved stock. Customer invoices use saved product, pricing and address snapshots. Reordering uses current prices, availability and cart version.

## Store panel

Use `GET /users/me/stores` to list owned stores and current memberships, including pending and suspended stores. Supply `storeId` for a single membership. Each result includes OWNER, MANAGER or CLERK. Store order detail includes the shipment when dispatched. The store returns list includes refund status.

Owners and managers can POST base64 `content` and required `alt` text to `/stores/{storeId}/products/{id}/images/upload`. JPEG, PNG and WebP still images up to 2 MiB and 16 megapixels are converted to WebP. MongoDB stores the image bytes and product URL in one transaction. The media URL serves images for active stores. Removing the image or archiving its product deletes the uploaded bytes.

## Payments, shipping events and returns

1. Start the API and worker with `LOCAL_PROVIDER_KEY` set to an independent 32-byte hex key. The `local` payment and shipping provider is for development and is disabled with `NODE_ENV=production`. A live payment gateway and carrier require their own adapters and credentials.
2. Send `checkoutId` and `provider: "local"` to `POST /payments/initiate` with an `Idempotency-Key`. The endpoint returns a payment ID and merchant reference. Poll `GET /payments/{id}` until it includes a provider reference.
3. Run `npm run payments:simulate -- <merchantRef> CAPTURED` or use `FAILED`. The simulator updates its ledger and sends a signed webhook to the local API. Add the final argument `verify` to record the result without sending the webhook, then submit the payment ID and provider reference to `POST /payments/verify` with an `Idempotency-Key`. The API reads the provider outcome before settlement.
4. Local webhooks use `X-Provider-Timestamp` (Unix seconds within five minutes) and `X-Provider-Signature` (hex HMAC-SHA256 using the decoded key over the UTF-8 prefix `<channel>.local.<timestamp>.` followed by the exact JSON bytes). Shipping events use channel `shipping` and send `eventId`, `tracking`, `status` and UTC `occurredAt` to `POST /webhooks/shipping/local` for shipments created with provider `local`.
5. Buyers can request a whole-order return within seven days of delivery using `POST /orders/{id}/returns`. Store managers approve or reject a request, then mark approved requests received. Receipt moves units to inspection at their original warehouses. Managers submit `POST /stores/{storeId}/returns/{id}/refund` with an `Idempotency-Key` after receipt. Buyers can check refund status through `GET /returns/{id}` and receive settlement notifications.
6. The worker also processes refunds for paid cancellations and late captures. It retries provider jobs with the same merchant reference and logs the job ID when a job exhausts retries. Allocated amounts stay reserved. After fixing the underlying issue, run `npm run payments:retry -- <jobId>` to requeue the same job.

## Admin reports and system probes

- `GET /admin/orders` and `GET /admin/audit-logs` support cursor pagination and UTC creation-time ranges. They require `orders.read` and `audit.read` respectively.
- The three reports require `reports.read`. Sales and customer ranges include `from` and exclude `to`. Sales count captures and settled refunds in paise in the periods when they occurred. Historical payments without capture timestamps use creation time, and older settled refunds use last update time. A store filter includes only that store’s share. Net sales can be negative.
- Customers count registrations and distinct buyers with paid checkouts in the interval. Repeat buyers completed at least two checkouts in that interval. A split checkout counts once. Inventory uses current active balances and counts a balance as low when available units are at or below its threshold.
- `GET /health` checks process liveness. `GET /ready` requires a writable replica-set primary, expected indexes, Redis and a worker heartbeat within 45 seconds. The worker refreshes its heartbeat every ten seconds during normal operation. Both probes are under `/api/v1`.

## Tests and layout

Run `npm test` with the Compose dependencies running. It compiles TypeScript and runs Jest with Supertest against a random local test database on the real replica set, Redis DB 14 and local SMTP. Tests drop their database on completion. The test mail is delivered to Mailpit.

* `src/platform` owns configuration, schema constraints, indexes, transaction boundaries, pagination, Redis limits and OpenAPI registration.
* `src/modules/auth` manages Argon2id passwords, JWTs, hashed one-time tokens, TOTP and encrypted email jobs. The worker leases one job at a time. Failed delivery retries up to eight attempts, after which the record stays available for investigation.
* `src/modules/users` scopes session and address queries by owner and soft-deletes profiles and addresses.
* `src/modules/access` manages permissions and roles. Role and permission links are bounded ObjectId arrays. Separate sessions, tokens, addresses and audit records grow independently. Expiry checks are immediate, with TTL indexes for eventual cleanup.

For the full storefront seed, provide ADMIN_EMAIL, ADMIN_PASSWORD, OWNER_PASSWORD and CUSTOMER_PASSWORD in the environment and run `SEED_CATALOG=true npm run seed` after building. Use passwords of 12–128 characters. With Docker Compose pass both additional variables with `-e OWNER_PASSWORD -e CUSTOMER_PASSWORD` to the seed command above. This creates owner@example.test and customer@example.test, Field Supply and Still Studio, nine products with images, variants, opening inventory and WELCOME10 in each shop. Repeat runs require the original credentials and preserve existing shops and stock. Omitting both additional passwords selects the original stationery seed.
