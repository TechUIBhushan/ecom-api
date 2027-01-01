/** @jest-environment ./tests/environment.js */
jest.mock("mongoose", () => global.nativeMongoose);
const mongoose = require("mongoose");
const { readFileSync } = require("node:fs");
const {
  db,
  api,
  http,
  identity,
  objectId,
  connect,
  disconnect,
} = require("./store-api");
const { Audit } = require("../dist/platform/models");
const { Checkout, Order } = require("../dist/modules/orders/models");
const { Payment, Refund } = require("../dist/modules/payments/models");
const { Warehouse, Balance } = require("../dist/modules/inventory/models");
const { heartbeat, beginShutdown } = require("../dist/platform/health");
const from = "2025-01-01T00:00:00.000Z";
const to = "2025-02-01T00:00:00.000Z";
const range = "?from=" + from + "&to=" + to;
const store = objectId();
const sibling = objectId();
let admin, buyer;
jest.setTimeout(30000);
beforeAll(async () => {
  await connect();
  admin = await identity("admin");
  buyer = await identity("customer");
});
afterAll(async () => {
  if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
  await disconnect();
});

test("browser access is limited to the configured origin", async () => {
  const origin = "http://localhost:4200";
  await api
    .options("/api/v1/health")
    .set("Origin", origin)
    .set("Access-Control-Request-Method", "GET")
    .expect(204)
    .expect("Access-Control-Allow-Origin", origin)
    .expect("Access-Control-Allow-Credentials", "true");
  const response = await api
    .get("/api/v1/health")
    .set("Origin", "https://other.example")
    .expect(200);
  expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  const { body } = await api.get("/openapi.json");
  for (const [path, status] of [
    ["/health", "UP"],
    ["/ready", "READY"],
  ]) {
    const schema =
      body.paths[path].get.responses[200].content["application/json"].schema;
    expect(schema.properties.data.properties.status.const).toBe(status);
  }
});

test("the generated OpenAPI contract matches all documented methods and paths", async () => {
  const contract = readFileSync("docs/design/endpoints.md", "utf8");
  const expected = [
    ...contract.matchAll(/^\| (GET|POST|PATCH|PUT|DELETE) \| `([^`]+)`/gm),
  ].map(([, method, path]) => method + " " + path);
  const {
    body: { paths },
  } = await api.get("/openapi.json").expect(200);
  const actual = Object.entries(paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => method.toUpperCase() + " " + path),
  );
  expect(actual.sort()).toEqual(expected.sort());
});

test("order, audit and report permissions reject ordinary customers", async () => {
  for (const path of [
    "/orders",
    "/audit-logs",
    "/reports/inventory",
    "/reports/sales" + range,
    "/reports/customers" + range,
  ])
    await http(buyer, "get", "/admin" + path, 403);
  await http(null, "get", "/admin/orders", 401);
  await http(
    admin,
    "get",
    "/admin/reports/sales?from=" + to + "&to=" + from,
    422,
  );
  await http(admin, "get", "/admin/audit-logs?from=" + to + "&to=" + from, 400);
});

async function purchase(amounts, capturedAt, status = "PAID") {
  const checkout = await Checkout.create({
    user: buyer.id,
    total: amounts.reduce((a, b) => a + b, 0),
    expiresAt: new Date(),
    status,
  });
  const payment = await Payment.create({
    checkout: checkout._id,
    user: buyer.id,
    amount: checkout.total,
    currency: "INR",
    refundable: 0,
    provider: "local",
    merchantRef: checkout.id,
    status: "CAPTURED",
    capturedAt,
  });
  const orders = amounts.map((total, index) => ({
    _id: objectId(),
    checkout: checkout._id,
    store: index ? sibling : store,
    user: objectId(buyer.id),
    total,
    status: status === "PAID" ? "CONFIRMED" : "CANCELLED",
    createdAt: capturedAt,
    deletedAt: null,
  }));
  await Order.collection.insertMany(orders);
  return { payment, orders };
}
test("sales use separate capture and refund periods and count store splits once per buyer", async () => {
  const { payment, orders } = await purchase([100, 250], new Date(from));
  await purchase([50], new Date(to));
  await purchase([20], new Date(from), "CANCELLED");
  const sales = "/admin/reports/sales";
  const customers = "/admin/reports/customers";
  const refund = {
    payment: payment._id,
    amount: 100,
    order: orders[0]._id,
    currency: "INR",
    merchantRef: "first",
    status: "SETTLED",
    settledAt: new Date(to),
  };
  await Refund.create(refund);
  await Refund.create({
    ...refund,
    merchantRef: "second",
    amount: 250,
    order: orders[1]._id,
    status: "PENDING",
    settledAt: undefined,
  });
  expect(await http(admin, "get", sales + range)).toEqual({
    captured: 370,
    refunded: 0,
    net: 370,
  });
  expect(
    await http(admin, "get", sales + range + "&storeId=" + sibling),
  ).toEqual({ captured: 250, refunded: 0, net: 250 });
  expect(await http(admin, "get", customers + range)).toEqual({
    uniqueBuyers: 1,
    repeatBuyers: 0,
    registrations: 0,
  });
  await purchase([30], new Date(from));
  expect((await http(admin, "get", customers + range)).repeatBuyers).toBe(1);
  const february = "?from=" + to + "&to=2025-03-01T00:00:00Z";
  expect(
    await http(admin, "get", sales + february + "&storeId=" + store),
  ).toEqual({ captured: 50, refunded: 100, net: -50 });
  expect(
    (await http(admin, "get", sales + february + "&storeId=" + sibling))
      .refunded,
  ).toBe(0);
  const list = await http(
    admin,
    "get",
    "/admin/orders" + range + "&storeId=" + store + "&status=CONFIRMED",
  );
  expect(list.map((order) => order.total).sort((a, b) => a - b)).toEqual([
    30, 100,
  ]);
});
test("inventory checks warehouse ownership and excludes archived balances", async () => {
  const warehouse = objectId();
  await Warehouse.collection.insertOne({
    _id: warehouse,
    store,
    deletedAt: null,
  });
  for (const available of [2, 4, 7])
    await Balance.create({
      store,
      warehouse,
      variant: objectId(),
      available,
      reserved: 1,
      inspection: 3,
      threshold: 2,
      deletedAt: available === 7 ? new Date() : null,
    });
  const path = "/admin/reports/inventory?warehouseId=" + warehouse;
  await http(admin, "get", path + "&storeId=" + sibling, 404);
  expect(await http(admin, "get", path + "&storeId=" + store)).toEqual({
    available: 6,
    reserved: 2,
    inspection: 6,
    lowStockCount: 1,
  });
});
test("store audit history includes admin status changes for that store", async () => {
  await Audit.collection.insertMany(
    [store, objectId()].map((id) => ({
      requestId: String(id),
      actor: objectId(admin.id),
      action: "patch /admin/stores/:id/status",
      resourceId: String(id),
      createdAt: new Date(),
    })),
  );
  const rows = await http(admin, "get", "/admin/audit-logs?storeId=" + String(store).toUpperCase());
  expect(rows.map((row) => row.resourceId)).toEqual([String(store)]);
});
test("audit filters and cursors retain rows with tied timestamps", async () => {
  const actor = objectId(admin.id);
  await Audit.collection.insertMany(
    ["first", "second"].map((requestId) => ({
      requestId,
      actor,
      store,
      action: "test",
      resourceId: "fixture",
      createdAt: new Date(from),
    })),
  );
  const url =
    "/api/v1/admin/audit-logs" +
    range +
    "&actorId=" +
    actor +
    "&storeId=" +
    store +
    "&action=test&limit=1";
  const read = (path) =>
    api.get(path).set("Authorization", "Bearer " + admin.token);
  const {
    body: { data, meta },
  } = await read(url).expect(200);
  expect(meta.nextCursor).toBeTruthy();
  const next = await read(url + "&cursor=" + meta.nextCursor).expect(200);
  expect(next.body.data[0].id).not.toBe(data[0].id);
  await read(
    url.replace("action=test", "action=other") + "&cursor=" + meta.nextCursor,
  ).expect(400);
});
test("readiness needs a recent worker and expected indexes while liveness survives dependency outages", async () => {
  expect(await http(null, "get", "/health")).toEqual({ status: "UP" });
  await http(null, "get", "/ready", 503);
  await heartbeat();
  expect(await http(null, "get", "/ready")).toEqual({ status: "READY" });
  expect(mongoose.connection.name).toBe(db);
  await Audit.collection.dropIndex("createdAt_-1__id_-1");
  await http(null, "get", "/ready", 503);
  await Audit.createIndexes();
  await http(null, "get", "/ready", 200);
  beginShutdown();
  await http(null, "get", "/ready", 503);
  await http(null, "get", "/health", 503);
});
