/** @jest-environment ./tests/environment.js */
jest.mock("mongoose", () => global.nativeMongoose);
const mongoose = require("mongoose");
const {
  db,
  api,
  objectId,
  identity,
  http,
  connect,
  disconnect,
} = require("./store-api");
const { seedCatalog } = require("../dist/modules/catalog/seed");
const {
  Balance,
  Movement,
  Warehouse,
} = require("../dist/modules/inventory/models");
const { Variant } = require("../dist/modules/catalog/models");
const { reserve, release } = require("../dist/modules/inventory/stock");

const address = {
  name: "Annex",
  recipient: "Receiving",
  phone: "1234567890",
  line1: "2 Main Road",
  city: "Pune",
  region: "MH",
  postalCode: "411001",
  country: "IN",
};
let owner,
  staff,
  store,
  base,
  inventory,
  warehouses,
  main,
  product,
  variant,
  variantId;
const adjust = (warehouseId, delta, status = 201, source = "available") =>
  http(owner, "post", inventory + "/adjustments", status, {
    warehouseId,
    variantId,
    delta,
    reason: "Count",
    source,
  });
const balances = () => http(staff, "get", inventory + "/" + variantId);
const hold = (quantity, operation) =>
  mongoose.connection.transaction((session) =>
    reserve(session, store, variant, quantity, operation),
  );
const cancel = (operation) =>
  mongoose.connection.transaction((session) =>
    release(session, store, variant, operation),
  );

beforeAll(async () => {
  await connect();
  owner = await identity("admin");
  staff = await identity("clerk");
  await seedCatalog("admin@example.test");
  await seedCatalog("admin@example.test");
  const sample = await Variant.findOne({ sku: "PG-A5-NAVY" });
  store = sample.store;
  product = sample.product;
  main = (await Warehouse.findOne({ store })).id;
  base = "/stores/" + store;
  inventory = base + "/inventory";
  warehouses = base + "/warehouses";
  await http(owner, "post", base + "/staff", 201, {
    userId: staff.id,
    role: "CLERK",
  });
});
beforeEach(async () => {
  const row = await Variant.create({
    store,
    product,
    sku: String(objectId()),
    price: 100,
    label: "Test",
  });
  variant = row._id;
  variantId = row.id;
});
afterAll(async () => {
  if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
  await disconnect();
});

test("warehouse isolation, staff permissions, threshold and retirement", async () => {
  expect(await http(staff, "get", warehouses)).toHaveLength(1);
  expect(await http(staff, "get", inventory)).toEqual([
    expect.objectContaining({ available: 20 }),
  ]);
  await http(staff, "post", warehouses, 403, address);
  const annex = await http(owner, "post", warehouses, 201, address);
  await http(owner, "post", warehouses, 409, address);
  const path = warehouses + "/" + annex.id;
  await http(owner, "patch", path, 200, { name: "New" });
  const other = await http(staff, "post", "/stores", 201, {
    name: "Other",
    slug: "other",
    shippingFee: 0,
  });
  const foreign = "/stores/" + other.id;
  await http(owner, "get", foreign + "/inventory", 404);
  await http(staff, "patch", foreign + "/warehouses/" + annex.id, 404, {
    name: "Taken",
  });
  const foreignWarehouse = await http(
    staff,
    "post",
    foreign + "/warehouses",
    201,
    address,
  );
  await adjust(foreignWarehouse.id, 1, 404);
  await http(staff, "get", foreign + "/inventory/" + variantId, 404);
  const threshold = { warehouseId: annex.id, threshold: 2 };
  await http(staff, "patch", inventory + "/" + variantId, 403, threshold);
  await http(owner, "patch", inventory + "/" + variantId, 200, threshold);
  await adjust(annex.id, 2);
  const low = inventory + "/low-stock?warehouseId=" + annex.id;
  expect(await http(staff, "get", low)).toHaveLength(1);
  await adjust(annex.id, 1);
  expect(await http(staff, "get", low)).toHaveLength(0);
  await http(owner, "delete", path, 409);
  await adjust(annex.id, -3);
  await http(owner, "delete", path, 204);
  expect(await balances()).toEqual([]);
  await http(owner, "get", low, 404);
  await adjust(annex.id, 1, 404);
  expect(
    await http(staff, "get", inventory + "/movements?warehouseId=" + annex.id),
  ).toHaveLength(3);
});

test("failed destination credit rolls back source debit and ledger before retry", async () => {
  const annex = await http(owner, "post", warehouses, 201, {
    ...address,
    name: "Overflow",
  });
  await adjust(main, 3);
  await adjust(annex.id, Number.MAX_SAFE_INTEGER);
  const transfer = {
    fromWarehouseId: main,
    toWarehouseId: annex.id,
    quantity: 1,
    variantId,
  };
  const path = inventory + "/transfers";
  await http(owner, "post", path, 422, { ...transfer, fromWarehouseId: "abc" });
  await http(owner, "post", path, 422, {
    ...transfer,
    toWarehouseId: main.toUpperCase(),
  });
  await http(owner, "post", path, 409, transfer);
  expect(await Balance.findOne({ variant, warehouse: main })).toMatchObject({
    available: 3,
  });
  expect(await Movement.countDocuments({ variant })).toBe(2);
  await adjust(annex.id, -Number.MAX_SAFE_INTEGER);
  const pair = await http(owner, "post", path, 201, transfer);
  expect(pair.map((row) => row.availableDelta)).toEqual([-1, 1]);
  expect(pair[0].operation).toBe(pair[1].operation);
  await expect(hold(3, "fragmented")).rejects.toMatchObject({
    code: "INSUFFICIENT_STOCK",
  });
  expect((await balances()).map((row) => row.available).sort()).toEqual([1, 2]);
  const query = inventory + "/movements?variantId=" + variantId + "&limit=1";
  const first = await api
    .get("/api/v1" + query)
    .set("Authorization", "Bearer " + staff.token)
    .expect(200);
  const next = await http(
    staff,
    "get",
    query + "&cursor=" + first.body.meta.nextCursor,
  );
  expect(next[0].id).not.toBe(first.body.data[0].id);
  await http(
    staff,
    "get",
    query + "&kind=ADJUST&cursor=" + first.body.meta.nextCursor,
    400,
  );
});

test("one reservation wins the last unit and a repeat release cannot consume another hold", async () => {
  await adjust(main, 1);
  const results = await Promise.allSettled([hold(1, "a"), hold(1, "b")]);
  expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
  expect(results.find((row) => row.status === "rejected").reason.code).toBe(
    "INSUFFICIENT_STOCK",
  );
  expect(await balances()).toMatchObject([{ available: 0, reserved: 1 }]);
  await adjust(main, -1, 409);
  const winner = await Movement.findOne({ variant, kind: "RESERVE" });
  await cancel(winner.operation);
  await hold(1, "c");
  await expect(cancel(winner.operation)).rejects.toMatchObject({ code: 11000 });
  expect(await balances()).toMatchObject([{ available: 0, reserved: 1 }]);
  await cancel("c");
  expect(await balances()).toMatchObject([{ available: 1, reserved: 0 }]);
});

test("inspection approves or discards existing units and rejects invalid adjustments", async () => {
  for (const bad of [0, 0.5, Number.MAX_SAFE_INTEGER + 1])
    await adjust(main, bad, 422);
  await adjust(main, -1, 409);
  expect(await balances()).toHaveLength(0);
  await Balance.create({ store, variant, warehouse: main, inspection: 3 });
  await adjust(main, 2, 201, "inspection");
  await adjust(main, -1, 201, "inspection");
  await adjust(main, 1, 409, "inspection");
  expect(await balances()).toMatchObject([{ available: 2, inspection: 0 }]);
  await adjust(main, -2);
  await http(
    owner,
    "delete",
    base + "/products/" + product + "/variants/" + variantId,
    204,
  );
  expect(await Balance.countDocuments({ variant, deletedAt: null })).toBe(0);
  await adjust(main, 1, 404);
});

test("retirement cannot race a first credit or strand an open shipment", async () => {
  const warehouse = await http(owner, "post", warehouses, 201, {
    ...address,
    name: "Shipping",
  });
  const path = warehouses + "/" + warehouse.id;
  const orders = mongoose.connection.collection("orders");
  const order = await orders.insertOne({
    store,
    status: "SHIPPED",
    lines: [{ warehouse: objectId(warehouse.id) }],
  });
  await http(owner, "delete", path, 409);
  await orders.updateOne(
    { _id: order.insertedId },
    { $set: { status: "CANCELLED" } },
  );
  const auth = "Bearer " + owner.token;
  const [retire, credit] = await Promise.all([
    api.delete("/api/v1" + path).set("Authorization", auth),
    api
      .post("/api/v1" + inventory + "/adjustments")
      .set("Authorization", auth)
      .send({
        warehouseId: warehouse.id,
        variantId,
        delta: 1,
        reason: "Receipt",
      }),
  ]);
  expect([
    [204, 404],
    [409, 201],
  ]).toContainEqual([retire.status, credit.status]);
  expect(await balances()).toHaveLength(credit.status === 201 ? 1 : 0);
});
