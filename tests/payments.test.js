/** @jest-environment ./tests/environment.js */
jest.mock("mongoose", () => global.nativeMongoose);
const mongoose = require("mongoose");
const {
  db,
  api,
  http,
  identity,
  objectId,
  connect,
  disconnect,
} = require("./store-api");
const { seedCatalog } = require("../dist/modules/catalog/seed");
const { Product, Variant } = require("../dist/modules/catalog/models");
const { Store } = require("../dist/modules/stores/models");
const {
  Balance,
  Movement,
  Warehouse,
} = require("../dist/modules/inventory/models");
const { Checkout, Order, Shipment } = require("../dist/modules/orders/models");
const {
  Payment,
  Refund,
  DispatchJob,
  ProviderEvent,
} = require("../dist/modules/payments/models");
const {
  dispatchNext,
  retryDispatch,
} = require("../dist/modules/payments/jobs");
const { expireHolds } = require("../dist/modules/orders/cancellation");
const {
  LocalIntent,
  LocalReceipt,
  dispatchRefund,
} = require("../dist/adapters/local");
const { sign } = require("../dist/adapters/signature");

let buyer, seller, other, variant, second, base, otherBase, destination;
jest.setTimeout(30000);
const command = (actor, path, input, key = String(objectId())) =>
  api
    .post("/api/v1" + path)
    .set("Authorization", "Bearer " + actor.token)
    .set("Idempotency-Key", key)
    .send(input);
const hook = (
  channel,
  event,
  status = 200,
  offset = 0,
  signedEvent = event,
) => {
  const timestamp = String(Math.floor(Date.now() / 1000) + offset);
  return api
    .post("/api/v1/webhooks/" + channel + "/local")
    .set("X-Provider-Timestamp", timestamp)
    .set(
      "X-Provider-Signature",
      sign(
        channel,
        timestamp,
        Buffer.from(JSON.stringify(signedEvent)),
      ).toString("hex"),
    )
    .send(event)
    .expect(status);
};
const timestamp = () => new Date().toISOString();
const balance = () => Balance.findOne({ variant: variant._id });
const paymentEvent = (
  { merchantRef, providerRef, amount, currency },
  type = "CAPTURED",
) => ({
  eventId: String(objectId()),
  type,
  merchantRef,
  providerRef,
  amount,
  currency,
  occurredAt: timestamp(),
});

beforeAll(async () => {
  await connect();
  seller = await identity("admin");
  buyer = await identity("buyer");
  other = await identity("other");
  await seedCatalog("admin@example.test");
  variant = await Variant.findOne({ sku: "PG-A5-NAVY" });
  base = "/stores/" + variant.store;
  const otherStore = await Store.create({
    owner: other.id,
    name: "Other",
    slug: "other",
    shippingFee: 0,
    status: "ACTIVE",
  });
  otherBase = "/stores/" + otherStore.id;
  const address = await http(buyer, "post", "/users/me/addresses", 201, {
    recipient: "Sam",
    phone: "1234567890",
    line1: "1 Main Road",
    city: "Pune",
    region: "MH",
    postalCode: "411001",
    country: "IN",
  });
  const source = await Product.findById(variant.product);
  const product = await Product.create({
    store: otherStore._id,
    category: source.category,
    brand: source.brand,
    name: "Pen",
    description: "Red ink",
    taxBps: 0,
  });
  second = await Variant.create({
    store: otherStore._id,
    product: product._id,
    sku: "PEN",
    label: "Red",
    price: 101,
  });
  const warehouse = await Warehouse.create({
    store: otherStore._id,
    name: "Other warehouse",
    recipient: "Sam",
    phone: "1234567890",
    line1: "1 Main Road",
    city: "Pune",
    region: "MH",
    postalCode: "411001",
    country: "IN",
  });
  await Balance.create({
    store: otherStore._id,
    warehouse: warehouse._id,
    variant: second._id,
    available: 5,
  });
  destination = { addressId: address.id, shippingOption: "STANDARD" };
});
afterAll(async () => {
  if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
  await disconnect();
});

async function place(extra) {
  await http(buyer, "post", "/cart/items", 201, {
    variantId: variant.id,
    quantity: 1,
  });
  if (extra)
    await http(buyer, "post", "/cart/items", 201, {
      variantId: extra.id,
      quantity: 1,
    });
  const { version, fingerprint } = await http(
    buyer,
    "post",
    "/checkout/preview",
    200,
    destination,
  );
  return (
    await command(buyer, "/orders", {
      ...destination,
      version,
      fingerprint,
    }).expect(201)
  ).body.data;
}

async function initiate(checkout) {
  const input = { checkoutId: checkout.checkoutId, provider: "local" };
  const route = "/payments/initiate";
  const [
    {
      body: { data },
    },
    {
      body: { data: replay },
    },
  ] = await Promise.all([
    command(buyer, route, input, "init-" + input.checkoutId).expect(202),
    command(buyer, route, input, "init-" + input.checkoutId).expect(202),
  ]);
  expect(replay).toEqual(data);
  await command(buyer, route, input).expect(409);
  expect(await dispatchNext()).toBe(true);
  return http(buyer, "get", "/payments/" + data.paymentId);
}

test("verification uses the provider ledger, captures one checkout and ignores stale failure", async () => {
  const placed = await place();
  const payment = await initiate(placed);
  expect(payment).toMatchObject({
    checkout: placed.checkoutId,
    checkoutStatus: "PENDING",
    expiresAt: placed.expiresAt,
  });
  const request = { paymentId: payment.id, providerRef: payment.providerRef };
  await http(other, "get", "/payments/" + payment.id, 404);
  await command(other, "/payments/verify", request).expect(404);
  await command(buyer, "/payments/verify", {
    ...request,
    providerRef: "wrong",
  }).expect(409);
  await command(buyer, "/payments/verify", request, "verify").expect(409);
  await LocalIntent.updateOne(
    { merchantRef: payment.merchantRef },
    { status: "CAPTURED" },
  );
  const {
    body: { data },
  } = await command(buyer, "/payments/verify", request, "verify").expect(200);
  const intent = await LocalIntent.findOne({
    merchantRef: payment.merchantRef,
  });
  expect((await Payment.findById(payment.id)).capturedAt).toEqual(
    intent.updatedAt,
  );
  expect(data).toMatchObject({
    status: "CAPTURED",
    amount: placed.total,
    refundable: placed.total,
  });
  expect(
    (await command(buyer, "/payments/verify", request, "verify").expect(200))
      .body.data,
  ).toEqual(data);
  await hook("payments", paymentEvent(payment, "FAILED"));
  expect(await http(buyer, "get", "/payments/" + payment.id)).toMatchObject({
    status: "CAPTURED",
    checkoutStatus: "PAID",
  });
  expect((await Checkout.findById(placed.checkoutId)).status).toBe("PAID");
  expect((await Order.findById(placed.orderIds[0])).status).toBe("CONFIRMED");
  expect(
    await Movement.countDocuments({
      operation: placed.orderIds[0],
      kind: "RELEASE",
    }),
  ).toBe(0);
});

test("signed payment events validate matching data and release stock on failure exactly once", async () => {
  const placed = await place();
  const payment = await initiate(placed);
  const failed = paymentEvent(payment, "FAILED");
  await hook(
    "payments",
    { ...failed, amount: failed.amount + 1 },
    401,
    0,
    failed,
  );
  await hook("payments", failed, 401, -301);
  await hook("payments", { ...failed, currency: "USD" }, 409);
  expect(await ProviderEvent.countDocuments({ eventId: failed.eventId })).toBe(
    0,
  );
  await Promise.all([hook("payments", failed), hook("payments", failed)]);
  await hook(
    "payments",
    { ...failed, occurredAt: new Date(Date.now() - 1000).toISOString() },
    409,
  );
  expect(await ProviderEvent.countDocuments({ eventId: failed.eventId })).toBe(
    1,
  );
  expect(await http(buyer, "get", "/payments/" + payment.id)).toMatchObject({
    status: "FAILED",
    checkoutStatus: "CANCELLED",
  });
  expect((await Payment.findById(payment.id)).status).toBe("FAILED");
  expect((await Order.findById(placed.orderIds[0])).status).toBe("CANCELLED");
  expect(
    await Movement.countDocuments({
      operation: placed.orderIds[0],
      kind: "RELEASE",
    }),
  ).toBe(1);
  await hook("payments", paymentEvent(payment));
  expect((await Order.findById(placed.orderIds[0])).status).toBe("CANCELLED");
  expect(await Refund.countDocuments({ payment: payment.id })).toBe(1);
  expect(await dispatchNext()).toBe(true);
});

test("timeout racing a late capture releases inventory and refunds without reviving the order", async () => {
  const placed = await place();
  const payment = await initiate(placed);
  const before = await balance();
  await Checkout.updateOne(
    { _id: placed.checkoutId },
    { expiresAt: new Date(Date.now() - 1000) },
  );
  const event = paymentEvent(payment);
  event.occurredAt = new Date(Date.now() - 60000).toISOString();
  await Promise.all([expireHolds(), hook("payments", event)]);
  expect((await Payment.findById(payment.id)).capturedAt).toEqual(
    new Date(event.occurredAt),
  );
  await hook("payments", event);
  const orderId = placed.orderIds[0];
  expect((await Order.findById(orderId)).status).toBe("CANCELLED");
  expect((await balance()).available).toBe(before.available + 1);
  expect(
    await Movement.countDocuments({ operation: orderId, kind: "RELEASE" }),
  ).toBe(1);
  const refund = await Refund.findOne({ order: orderId });
  expect(refund.amount).toBe(placed.total);
  expect((await Payment.findById(payment.id)).refundable).toBe(0);
  const receipt = await dispatchRefund(
    await Payment.findById(payment.id),
    refund,
  );
  const job = await DispatchJob.findOneAndUpdate(
    { resource: refund._id },
    { state: "LEASED", lease: "expired", dueAt: new Date(Date.now() - 1000) },
  );
  expect(await dispatchNext()).toBe(true);
  expect((await DispatchJob.findById(job.id)).state).toBe("DONE");
  expect((await Refund.findById(refund.id)).settledAt).toEqual(
    receipt.createdAt,
  );
  expect((await Refund.findById(refund.id)).providerRef).toBe(
    receipt.providerRef,
  );
  expect(
    await LocalReceipt.countDocuments({ merchantRef: refund.merchantRef }),
  ).toBe(1);
  expect(await http(buyer, "get", "/payments/" + payment.id)).toMatchObject({
    refundStatus: "FULL",
    refunded: placed.total,
  });
});

test("shipping orders events chronologically and returns enter inspection before a refund", async () => {
  const placed = await place();
  const payment = await initiate(placed);
  await hook("payments", paymentEvent(payment));
  const order = "/orders/" + placed.orderIds[0];
  await http(buyer, "post", order + "/returns", 409, {
    reason: "Changed mind",
  });
  await http(seller, "patch", base + order + "/status", 200, {
    status: "PACKED",
  });
  const shipment = await http(
    seller,
    "post",
    base + order + "/shipments",
    201,
    { provider: "local", tracking: "test-delivery" },
  );
  const ship = (status, occurredAt = timestamp()) => ({
    eventId: String(objectId()),
    tracking: shipment.tracking,
    status,
    occurredAt,
  });
  await hook(
    "shipping",
    ship("DELIVERED", new Date(Date.now() - 2000).toISOString()),
  );
  expect((await Shipment.findById(shipment.id)).status).toBe("SHIPPED");
  const delivered = ship("DELIVERED");
  const manual = await http(
    seller,
    "patch",
    base + "/shipments/" + shipment.id,
    200,
    { status: "IN_TRANSIT" },
  );
  expect(manual.eventAt).toBe(shipment.eventAt);
  expect((await http(seller, "get", base + order)).shipment).toMatchObject({
    id: shipment.id,
    status: "IN_TRANSIT",
  });
  await Promise.all([hook("shipping", delivered), hook("shipping", delivered)]);
  await hook("shipping", ship("IN_TRANSIT"));
  expect((await Shipment.findById(shipment.id)).status).toBe("DELIVERED");

  expect(await http(buyer, "get", order)).toMatchObject({
    invoiceAvailable: true,
    canReturn: true,
  });
  const row = await http(buyer, "post", order + "/returns", 201, {
    reason: "Item did not fit",
  });
  expect(await http(buyer, "get", order)).toMatchObject({
    canReturn: false,
    returnId: row.id,
  });
  await http(other, "get", "/returns/" + row.id, 404);
  await http(other, "patch", otherBase + "/returns/" + row.id, 404, {
    status: "APPROVED",
  });
  await http(buyer, "post", order + "/returns", 409, { reason: "Duplicate" });
  const returnPath = base + "/returns/" + row.id;
  await http(seller, "patch", returnPath, 409, { status: "RECEIVED" });
  await command(seller, returnPath + "/refund", {}).expect(409);
  expect(await http(seller, "get", base + "/returns")).toContainEqual(
    expect.objectContaining({ id: row.id, refundStatus: "NOT_REQUESTED" }),
  );
  await http(seller, "patch", returnPath, 200, { status: "APPROVED" });
  const before = await balance();
  await http(seller, "patch", returnPath, 200, { status: "RECEIVED" });
  await http(seller, "patch", returnPath, 409, { status: "RECEIVED" });
  await http(buyer, "post", "/products/" + variant.product + "/reviews", 201, {
    rating: 3,
    body: "The item arrived but did not fit.",
  });
  expect((await balance()).inspection).toBe(before.inspection + 1);
  expect((await balance()).available).toBe(before.available);
  expect(
    await Movement.countDocuments({ kind: "RETURN", operation: row.id }),
  ).toBe(1);
  await Payment.updateOne(
    { _id: payment.id },
    { refundable: placed.total - 1 },
  );
  await command(seller, returnPath + "/refund", {}, "refund").expect(409);
  expect(await Refund.countDocuments({ order: placed.orderIds[0] })).toBe(0);
  await Payment.updateOne({ _id: payment.id }, { refundable: placed.total });
  const {
    body: { data },
  } = await command(seller, returnPath + "/refund", {}, "refund").expect(202);
  expect(
    (await command(seller, returnPath + "/refund", {}, "refund").expect(202))
      .body.data,
  ).toEqual(data);
  await command(seller, returnPath + "/refund", {}).expect(409);

  // Reconcile an exhausted job without allocating the captured balance again.
  await DispatchJob.updateOne({ _id: data.operationId }, { state: "DEAD" });
  await Refund.updateOne({ _id: data.refundId }, { status: "FAILED" });
  expect(await http(seller, "get", base + "/returns")).toContainEqual(
    expect.objectContaining({ id: row.id, refundStatus: "FAILED" }),
  );
  expect(await retryDispatch(data.operationId)).toBe(true);
  expect(await dispatchNext()).toBe(true);
  expect(await http(buyer, "get", "/returns/" + row.id)).toMatchObject({
    status: "RECEIVED",
    refundStatus: "SETTLED",
  });
  const notes = await http(buyer, "get", "/notifications?unread=true");
  const settled = notes.find(
    (note) => note.key === "refund:" + data.refundId + ":settled",
  );
  expect(settled).toBeDefined();
  await http(other, "patch", "/notifications/" + settled.id + "/read", 404);
  await http(buyer, "patch", "/notifications/" + settled.id + "/read");
  await http(buyer, "patch", "/notifications/read-all");
  expect(await http(buyer, "get", "/notifications?unread=true")).toEqual([]);
});

test("rejects a return after seven days and rolls back a capture with inconsistent order totals", async () => {
  const placed = await place();
  const payment = await initiate(placed);
  const original = await Order.findById(placed.orderIds[0]);
  await Order.collection.updateOne(
    { _id: original._id },
    { $inc: { total: 1 } },
  );
  const event = paymentEvent(payment);
  await hook("payments", event, 409);
  expect((await Checkout.findById(placed.checkoutId)).status).toBe("PENDING");
  expect(
    (await LocalIntent.findOne({ merchantRef: payment.merchantRef })).status,
  ).toBe("PENDING");
  expect(await ProviderEvent.countDocuments({ eventId: event.eventId })).toBe(
    0,
  );
  await Order.collection.updateOne(
    { _id: original._id },
    { $set: { total: original.total } },
  );
  await hook("payments", event);
  await Order.updateOne(
    { _id: original._id },
    {
      status: "DELIVERED",
      deliveredAt: new Date(Date.now() - 7 * 86400000 - 1000),
    },
  );
  await http(buyer, "post", "/orders/" + original.id + "/returns", 409, {
    reason: "Late",
  });
});

test("a multi-store capture retains both holds and paid cancellation refunds only one order", async () => {
  const placed = await place(second);
  const payment = await initiate(placed);
  await hook("payments", paymentEvent(payment));
  const orders = await Order.find({ checkout: placed.checkoutId });
  expect(orders.map((order) => order.status)).toEqual([
    "CONFIRMED",
    "CONFIRMED",
  ]);
  const cancelled = orders.find((order) => order.store.equals(second.store));
  await command(buyer, "/orders/" + cancelled.id + "/cancel", {
    reason: "Changed mind",
  }).expect(200);
  expect(await dispatchNext()).toBe(true);
  expect(await http(buyer, "get", "/payments/" + payment.id)).toMatchObject({
    refundStatus: "PARTIAL",
    refunded: cancelled.total,
    refundable: placed.total - cancelled.total,
  });
  expect(
    await Order.countDocuments({
      checkout: placed.checkoutId,
      status: "CONFIRMED",
    }),
  ).toBe(1);
  expect(
    await Movement.countDocuments({
      operation: { $in: placed.orderIds },
      kind: "RELEASE",
    }),
  ).toBe(1);
});
