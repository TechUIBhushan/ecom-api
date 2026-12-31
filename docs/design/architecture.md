# Ecom API architecture

Read alongside [collections and ER diagram](collections.md) and [HTTP contract](endpoints.md).

## Business rules

* One checkout groups up to 10 store orders and takes one payment. The customer and the store use the same store-order ID. Cancelling any unpaid order cancels the entire checkout so the payment amount stays fixed. After payment a customer can cancel one CONFIRMED order for a full refund until packing.
* Default to INR paise, one store-specific percentage coupon per cart, standard shipping per store, a 15-minute hold and a seven-day return window after delivery. Support one shipment and one whole-order return per store order. Returned units enter inspection before resale.
* Verified users can create stores pending admin approval. Owner grants manager or clerk access. Admin permissions are global, store access always requires membership. Payment and carrier providers remain a choice for integration. Use signed local test providers for development.

## Runtime and folder structure

Node.js LTS and TypeScript run a modular monolith with two processes from one Docker image. Express handles HTTP. A worker polls durable MongoDB jobs and expires holds every 30 seconds. Redis supplies distributed rate limits and worker heartbeats. Authentication throttles fail closed when Redis is unavailable. MongoDB is authoritative for sessions, orders, inventory and job state.

```text
src/
  app.ts                 Express composition, OpenAPI and middleware
  server.ts              API process, graceful shutdown
  worker.ts              job leases, retries, hold expiry
  seed.ts                administrator and sample catalog bootstrap
  platform/              configuration, MongoDB, Redis, errors, HTTP, OpenAPI and health
  modules/
    auth/ users/ access/                 phase 2
    stores/ catalog/ reviews/            phase 3
    inventory/                           phase 4
    cart/ orders/                       phase 5
    payments/ returns/ notifications/    phase 6
    admin/                              phase 7
  adapters/              local provider ledger, simulator and signatures
docs/design/            API contract, architecture and data model
tests/                   Jest unit, integration and provider contracts
Dockerfile
compose.yaml
.env.example
README.md
```

Each module owns routes, request DTOs, service policies and Mongoose models. Routes authenticate, validate and authorize before invoking services. Orchestrators pass one ClientSession through every participating service. No parallel queries on a transaction session. Persist audit events from phase 2 onward. Project only public DTO fields. Use request IDs for HTTP responses and audit records. Use job IDs for dispatch failures.

Compose runs Mongo with --replSet rs0, a one-shot initializer that checks existing configuration before initiating, and a writable-primary health gate before migrations, seed, API and worker. Use a hostname resolvable by all clients. Run Jest integration against a disposable replica set. Production requires redundant members, authenticated TLS connections and backups. Health tests the process. Readiness checks primary, expected indexes, Redis and recent worker heartbeat.

## Identity and authorization

Normalize email and hash passwords with Argon2id. Short-lived signed JWTs carry subject, session ID, issuer, audience and expiry. Verify algorithm, signature and claims, then check live user, session expiry, revocation and current role bindings. Rotate high-entropy refresh credentials by comparing their digest atomically, revoke the family on proven replay. Keep consumed digests until family expiry. Logout-all, password changes and suspension revoke sessions. Use single-use expiring token digests for email and password actions. Return generic responses for recovery and resend. Deliver links via encrypted jobs. TOTP uses an encrypted pending secret until enrollment verification. Login challenges issue no session until successful verification. Rate-limit by identity and IP. Require recent credentials for sensitive changes.

Allow only explicit DTO keys, scalar types, canonical ObjectIds, bounded strings, enum values and safe integers. Use strict Zod input objects, server-built predicates and operators, strict Mongoose schemas and update validators. Enforce cross-field constraints in services and atomic predicates because update validators skip some operators. Scope queries by user or store plus resource ID. Reject deleted parents, suspended stores for new sales and mismatched foreign keys. Suspension blocks store writes. Guard final admin removal using a serialized policy write.

## Stock and money

Each warehouse balance stores available, reserved and inspection units. Physical stock is their sum. Reserve by matching the unique store, warehouse and variant and applying the following change inside the checkout transaction.

```ts
const result = await Balance.updateOne(
  { store, warehouse, variant, available: { $gte: quantity } },
  { $inc: { available: -quantity, reserved: quantity } },
  { session, runValidators: true }
)
if (result.modifiedCount !== 1) throw new StockConflict()
```

Validate positive quantities before writing. Choose one active warehouse with enough stock per line in stable ID order. Record its ID on the order. Retry transient write conflicts with a fresh snapshot. Reject fragmented stock if no single warehouse qualifies. Append a movement per mutation. Transfers conditionally debit available units and credit a distinct warehouse in the same store in one transaction, recording paired movements. Adjustments require a reason. Prevent deletion of warehouses with stock or open obligations. Serialize warehouse retirement against balance creation via a shared store write.

For each store compute line gross = quantity × current variant price. Round percentage discounts half up in basis points on eligible gross, distribute integer remainder by largest fractional share with variant ID tie-breaks. Round tax half up per discounted line using product tax basis points. Sum gross − discounts + tax + configured shipping once per store. Use BigInt intermediates and range-check before storing integer Numbers. Preview is advisory. Checkout revalidates references, active dates, prices and coupon, rejects stale preview fingerprints and stores immutable line, address and total snapshots. Never accept client prices, tax, discounts or payment amounts.

## Transaction boundaries and race handling

1. For placement, initiation, verification and refund commands require an Idempotency-Key. Scope by actor and operation, hash normalized body and path. Store the unique key, digest and encrypted result in the same transaction as the operation. Replays return the saved result, conflicts return 409. On a duplicate race read the committed winner. Keep financial keys for the life of the record. Every cart mutation increments its version. Checkout claims that version, reserves all lines, creates the group and one PENDING order per store, clears the cart atomically. A failure rolls back every store.
2. Initiation creates one payment intent per checkout and a durable dispatch job. Call providers outside transactions with a stable merchant reference and provider idempotency key. Verify signed raw webhook bodies with timestamp limits, deduplicate by provider, channel and event ID in the transaction. For customer verification fetch authoritative provider status. Match reference, amount, currency and account. Never trust client success flags.
3. Verified capture before expiry claims the PENDING group with a conditional write, marks payment captured and confirms all orders atomically. Keep reserved units until shipment. Failure, timeout worker or unpaid cancellation must win the same PENDING guard, release each reservation once with reserved ≥ quantity, append movements and cancel orders together. Verify deadline in the capture write even during worker downtime. Late capture after cancellation records funds and enqueues a compensating full refund without reviving orders. Reconcile ambiguous gateway results by reference before retrying. A stale failure cannot reverse capture.
4. PENDING → CONFIRMED → PACKED → SHIPPED → DELIVERED → RETURNED. PENDING or CONFIRMED → CANCELLED only. Require current state in every write, return 409 for invalid transitions. Packing is a staff action. Shipment creation decrements reserved units, records dispatch and advances PACKED → SHIPPED atomically. Carrier or staff delivery advances SHIPPED → DELIVERED. Ignore duplicate or older provider events. Paid cancellation releases reservations and opens a refund together.
5. Return REQUESTED → APPROVED → RECEIVED or REQUESTED → REJECTED. Receipt moves units to inspection once and marks the order RETURNED. Refund request requires RECEIVED. In one transaction claim the unique order refund, conditionally decrement payment refundable balance by the order total and enqueue dispatch. Use one refund per store order also for cancellations and late capture. Finalize provider result, audit and notification atomically. Keep failed or uncertain amounts allocated until reconciliation and retry the same reference. Derive partial versus full refunds from settled refund totals.
6. Jobs use atomic leases, capped exponential backoff, dead-letter alerts and deduplication keys. A crash after provider acceptance must replay with the same key or query by reference. Encrypt email payloads. Dispatch jobs reference the payment or refund by ID. Monitor oldest due hold, job lag, failed refunds and reconciliation mismatches.

## Acceptance gates for subsequent phases

Add tests with each module. Cover token rotation, revocation, tenant scoping, invalid input, disabled users, ownership, pagination ties, price rounding, lifecycle edges and snapshot immutability. Race two buyers for the last unit, race timeout against capture and repeat a transfer after a forced rollback. Assert balances, movements, jobs and order counts. Replay keys with same and different payloads, reorder webhooks, simulate crashes after refunds, and check multi-store cancellation accounting. Phase 7 verifies OpenAPI route parity, Docker cold start and restart, seed repeatability, index creation, worker recovery and the full Jest suite. Stop for review at each phase.
