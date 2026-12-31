# Collection design

The runtime uses Mongoose 9. Shared schema options and constraints live in [platform/schema.ts](../../src/platform/schema.ts). [Platform models](../../src/platform/models.ts) cover identity, roles, audit logs and mail. The domain schemas live in [modules](../../src/modules), with [command idempotency](../../src/platform/idempotency.ts) and [local provider records](../../src/adapters/local.ts) maintained separately. ObjectId primary keys, createdAt, updatedAt and version keys are implicit. MongoDB does not enforce foreign keys. Services must verify all parent IDs and tenant relationships within the write transaction.

## Relationships

Lines represent ownership or lookup direction. Snapshot fields are embedded values.

```mermaid
erDiagram
  User }o--o{ Role : assigned
  Role }o--o{ Permission : grants
  User ||--o{ Session : opens
  Session o|--o{ Token : rotates
  User ||--o{ Token : receives
  User ||--o{ Address : saves
  User ||--o{ Store : owns
  Store ||--o{ Staff : grants
  User ||--o{ Staff : holds
  Store ||--o{ Product : lists
  Brand ||--o{ Product : brands
  Category ||--o{ Product : classifies
  Product ||--o{ Variant : offers
  Product ||--o{ Review : receives
  User ||--o{ Review : writes
  Store ||--o{ Warehouse : operates
  Warehouse ||--o{ Balance : holds
  Variant ||--o{ Balance : counted
  Balance ||--o{ Movement : "by stock key"
  Store ||--o{ Coupon : issues
  User ||--o| Cart : has
  Coupon o|--o{ Cart : applied
  Cart }o--o{ Variant : "embedded items"
  User ||--o{ Wish : saves
  Product ||--o{ Wish : saved
  User ||--o{ Checkout : places
  Checkout ||--|{ Order : splits
  Store ||--o{ Order : fulfills
  Order }o--|{ Variant : "snapshot lines"
  Order ||--o| Shipment : ships
  Checkout ||--o| Payment : funds
  Payment ||--o{ Refund : offsets
  Order ||--o| ReturnRequest : receives
  ReturnRequest o|--o| Refund : triggers
  Order ||--o| Refund : credits
  User ||--o{ Idempotency : commands
  User ||--o{ Notification : receives
  User o|--o{ Audit : acts
  ProviderEvent {
    string channel
    string provider
    string eventId
  }
  Payment ||--o| LocalIntent : simulates
  Refund ||--o| LocalReceipt : settles
  DispatchJob {
    ObjectId resource
    string kind
    string state
    date dueAt
  }
```

ProviderEvent is an independent inbox for deduplication. DispatchJob references a payment or refund by kind and resource ID. Mail stores an encrypted payload for SMTP delivery. Audit preserves the action and resource ID across deletion.

## Aggregate boundaries

* Embed up to 100 cart lines and 10 product images. Each has an ID for patch or removal. Enforce distinct variants per cart with versioned writes. Limit roles per user to 10 and permissions per role to 100. Store IDs reference shared definitions, so a permission edit takes effect on next authorization.
* Copy recipient and mailing fields, product name, SKU, label, quantity, unit price, discount, tax and fulfillment warehouse into immutable order snapshots. Up to 100 lines share the order lifetime and invoice read. References enable reordering against current terms. Allow only state, delivery date and archival changes after insert. Exclude internal allocation data from customer views.
* Store users, staff memberships, addresses, taxonomy, warehouses and variants independently for scoped queries and updates. Duplicate store IDs on tenant records for scoped predicates. One balance per stock key prevents growing product documents. Reviews, wishes, movements, notifications, jobs, events and audit entries grow independently. Paginate these collections.
* Soft-delete resources carrying deletedAt. Include deletedAt = null in active queries and partial unique lookups. Keep account email unique after deletion. Reject deletion of referenced taxonomy, stores with active obligations and stock-bearing variants. Retain financial records and append-only movements. Archive orders without changing settlement reports. Remove ephemeral cart items and wishes directly.
* Validate start before end, role and ID uniqueness in arrays, stock bounds, aggregate sums, currency consistency, return eligibility and state transitions in services. All order identifiers are scoped. Use optimistic version checks on read-modify-write paths. For low-stock queries compare available ≤ threshold after matching store and optional warehouse.
* Initialize model indexes before serving requests. Readiness checks for missing definitions. Treat duplicate keys as conflicts or idempotent replay. Explicitly check token expiry because TTL cleanup is asynchronous. Checkout expiry is a worker scan. No TTL deletes orders, reservations or financial keys.

## Index catalog

The 33 models declare 81 indexes in addition to the unique MongoDB _id indexes. + is ascending and − descending.

| Model | Keys in order | Constraint |
|---|---|---|
| Permission | code + | unique |
| Role | name + | unique · {"deletedAt":null} |
| User | email + | unique |
| User | createdAt + | lookup |
| User | status +, createdAt − | lookup |
| Session | user +, revokedAt +, expiresAt + | lookup |
| Session | expiresAt + | TTL +0s |
| Token | digest + | unique |
| Token | expiresAt + | TTL +0s |
| Token | user +, purpose + | lookup |
| Address | user +, deletedAt + | lookup |
| Audit | createdAt −, _id − | lookup |
| Audit | actor +, createdAt − | lookup |
| Audit | store +, createdAt − | lookup |
| Mail | dueAt + | lookup |
| Store | slug + | unique · {"deletedAt":null} |
| Store | owner +, deletedAt + | lookup |
| Store | status +, deletedAt +, createdAt −, _id − | lookup |
| Staff | store +, user + | unique · {"deletedAt":null} |
| Staff | user +, deletedAt + | lookup |
| Idempotency | actor +, operation +, key + | unique |
| Category | slug + | unique · {"deletedAt":null} |
| Brand | slug + | unique · {"deletedAt":null} |
| Product | name text, description text | lookup |
| Product | store +, deletedAt +, createdAt −, _id − | lookup |
| Product | deletedAt +, name +, _id + | lookup |
| Product | category +, brand +, deletedAt + | lookup |
| Product | brand +, deletedAt + | lookup |
| Variant | store +, sku + | unique · {"deletedAt":null} |
| Variant | product +, deletedAt + | lookup |
| ReturnRequest | order + | unique |
| ReturnRequest | user +, createdAt −, _id − | lookup |
| ReturnRequest | store +, createdAt −, _id − | lookup |
| ReturnRequest | store +, status +, createdAt −, _id − | lookup |
| Warehouse | store +, name + | unique · {"deletedAt":null} |
| Warehouse | store +, deletedAt +, createdAt −, _id − | lookup |
| Balance | store +, variant +, warehouse + | unique |
| Balance | store +, warehouse +, available + | lookup |
| Balance | store +, deletedAt +, createdAt −, _id − | lookup |
| Movement | store +, operation +, variant +, kind + | unique |
| Movement | store +, createdAt −, _id − | lookup |
| Movement | store +, variant +, createdAt −, _id − | lookup |
| Movement | store +, warehouse +, createdAt −, _id − | lookup |
| Coupon | store +, code + | unique · {"deletedAt":null} |
| Coupon | store +, deletedAt +, createdAt −, _id − | lookup |
| Cart | user + | unique |
| Wish | user +, product + | unique |
| Wish | user +, createdAt −, _id − | lookup |
| Checkout | status +, expiresAt + | lookup |
| Checkout | user +, createdAt − | lookup |
| Order | createdAt −, _id − | lookup |
| Order | checkout +, store + | unique |
| Order | user +, status +, lines.variant + | lookup |
| Order | user +, createdAt −, _id − | lookup |
| Order | store +, status +, createdAt −, _id − | lookup |
| Order | store +, createdAt −, _id − | lookup |
| Order | status +, createdAt − | lookup |
| Shipment | order + | unique |
| Shipment | provider +, tracking + | unique |
| Shipment | store +, status + | lookup |
| Notification | user +, key + | unique |
| Notification | user +, readAt +, createdAt − | lookup |
| Notification | user +, createdAt −, _id − | lookup |
| Review | user +, product + | unique · {"deletedAt":null} |
| Review | user +, product +, createdAt −, _id − | lookup |
| Review | product +, status +, deletedAt +, createdAt −, _id − | lookup |
| Payment | status +, capturedAt + | lookup |
| Payment | checkout + | unique |
| Payment | merchantRef + | unique |
| Payment | provider +, providerRef + | unique · {"providerRef":{"$type":"string"}} |
| Refund | status +, settledAt + | lookup |
| Refund | order + | unique |
| Refund | merchantRef + | unique |
| Refund | payment +, status + | lookup |
| Refund | status +, createdAt + | lookup |
| ProviderEvent | channel +, provider +, eventId + | unique |
| DispatchJob | kind +, resource + | unique |
| DispatchJob | state +, dueAt + | lookup |
| LocalIntent | merchantRef + | unique |
| LocalIntent | providerRef + | unique |
| LocalReceipt | merchantRef + | unique |
