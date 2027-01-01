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
const { Product, Variant } = require("../dist/modules/catalog/models");
const { Store } = require("../dist/modules/stores/models");
const {
  Warehouse,
  Balance,
  Movement,
} = require("../dist/modules/inventory/models");
const { Checkout, Order } = require("../dist/modules/orders/models");
const { Payment, Refund } = require("../dist/modules/payments/models");
const { expireHolds } = require("../dist/modules/orders/cancellation");
const address = {
  recipient: "Sam",
  phone: "1234567890",
  line1: "1 Main Road",
  city: "Pune",
  region: "MH",
  postalCode: "411001",
  country: "IN",
};
let owner, buyer, other, first, second, base, destination;
jest.setTimeout(30000);
const add = (variant, quantity = 1) =>
  http(buyer, "post", "/cart/items", 201, { variantId: variant.id, quantity });
const command = (path, body, key) =>
  api
    .post("/api/v1" + path)
    .set("Authorization", "Bearer " + buyer.token)
    .set("Idempotency-Key", key)
    .send(body);
const place = (input, key = String(objectId())) =>
  command("/orders", input, key);
const cancel = (id, key = String(objectId())) =>
  command("/orders/" + id + "/cancel", { reason: "Changed mind" }, key);
async function preview() {
  const { version, fingerprint, providers } = await http(
    buyer,
    "post",
    "/checkout/preview",
    200,
    destination,
  );
  expect(providers).toEqual(expect.any(Array));
  return { ...destination, version, fingerprint };
}
async function paidFixture(result) {
  await Checkout.updateOne({ _id: result.checkoutId }, { status: "PAID" });
  await Order.updateMany(
    { checkout: result.checkoutId },
    { status: "CONFIRMED" },
  );
  return Payment.create({
    user: buyer.id,
    checkout: result.checkoutId,
    amount: result.total,
    currency: "INR",
    provider: "test",
    status: "CAPTURED",
    merchantRef: result.checkoutId,
    refundable: result.total,
  });
}
beforeAll(async () => {
  await connect();
  owner = await identity("admin");
  buyer = await identity("buyer");
  other = await identity("other");
  await seedCatalog("admin@example.test");
  first = await Variant.findOne({ sku: "PG-A5-NAVY" });
  base = "/stores/" + first.store;
  const store = await Store.create({
    owner: other.id,
    name: "Second",
    slug: "second",
    status: "ACTIVE",
    shippingFee: 100,
  });
  const source = await Product.findById(first.product);
  const product = await Product.create({
    store: store.id,
    category: source.category,
    brand: source.brand,
    name: "Pen",
    description: "Ink",
    taxBps: 500,
  });
  second = await Variant.create({
    store: store.id,
    product: product.id,
    sku: "PEN",
    label: "Red",
    price: 101,
  });
  const warehouse = await Warehouse.create({
    ...address,
    store: store.id,
    name: "Main",
  });
  await Balance.create({
    store: store.id,
    warehouse: warehouse.id,
    variant: second.id,
    available: 10,
  });
});
beforeEach(async () => {
  await http(buyer, "delete", "/cart", 204);
  destination = {
    shippingOption: "STANDARD",
    addressId: (await http(buyer, "post", "/users/me/addresses", 201, address))
      .id,
  };
});
afterAll(async () => {
  if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
  await disconnect();
});

test("cart merges combine quantities, reject stale versions and isolate wishlist items", async () => {
  const item = { variantId: first.id, quantity: 1 };
  const cart = await add(first);
  expect(cart.stores[0].storeName).toBeTruthy();
  const merge = { version: cart.version, items: [item, item] };
  const merged = await http(buyer, "post", "/cart/merge", 200, merge);
  expect(merged.items).toMatchObject([{ quantity: 3 }]);
  await http(buyer, "post", "/cart/merge", 409, merge);
  await http(buyer, "post", "/cart/items", 422, { ...item, quantity: 999 });
  await http(buyer, "post", "/cart/items", 422, { ...item, price: 1 });
  const path = "/cart/items/" + cart.items[0].id;
  await http(other, "delete", path, 404);
  await http(buyer, "patch", path, 200, { quantity: 2 });
  await http(buyer, "delete", path, 204);
  expect((await http(buyer, "get", "/cart")).items).toEqual([]);
  const wish = { productId: String(first.product) };
  await http(buyer, "post", "/wishlist/items", 201, wish);
  await http(buyer, "post", "/wishlist/items", 409, wish);
  expect(await http(buyer, "get", "/wishlist")).toMatchObject([
    { id: wish.productId },
  ]);
  expect(await http(other, "get", "/wishlist")).toEqual([]);
  await http(buyer, "delete", "/wishlist/items/" + wish.productId, 204);
});

test("coupons apply to one store, changed terms or addresses invalidate quotes", async () => {
  const path = base + "/coupons";
  const coupon = {
    code: "Sale",
    discountBps: 1000,
    startsAt: "2020-01-01T00:00:00Z",
    endsAt: "2099-01-01T00:00:00Z",
  };
  const row = await http(owner, "post", path, 201, coupon);
  await http(owner, "post", path, 409, coupon);
  await http(other, "get", path, 404);
  expect(await http(owner, "get", path + "?code=sale")).toHaveLength(1);
  await add(second);
  const apply = { code: "sale", storeId: String(first.store) };
  await http(buyer, "post", "/cart/coupon", 422, apply);
  await add(first);
  const cart = await http(buyer, "post", "/cart/coupon", 200, apply);
  expect(cart.stores).toMatchObject([
    { discount: 2490, tax: 2689, total: 29999 },
    { discount: 0, tax: 5, total: 206 },
  ]);
  const quote = await preview();
  await http(owner, "patch", path + "/" + row.id, 200, { discountBps: 2000 });
  await place(quote).expect(409);
  const next = await preview();
  await http(
    buyer,
    "patch",
    "/users/me/addresses/" + destination.addressId,
    200,
    { city: "Delhi" },
  );
  await place(next).expect(409);
  await http(owner, "delete", path + "/" + row.id, 204);
  await http(buyer, "post", "/checkout/preview", 409, destination);
  await http(buyer, "delete", "/cart/coupon", 204);
  await http(other, "post", "/checkout/preview", 409, destination);
});

test("multi-store failure rolls back every write and concurrent retries replay one checkout", async () => {
  await add(first);
  await add(second);
  const options = await http(
    buyer,
    "get",
    "/checkout/shipping-options?addressId=" + destination.addressId,
  );
  expect(options[0].stores).toHaveLength(2);
  const input = await preview();
  await http(buyer, "post", "/orders", 400, input);
  const count = await Order.countDocuments();
  const before = await Balance.findOne({ variant: first._id });
  const stock = await Balance.findOne({ variant: second._id });
  await Balance.updateOne({ _id: stock._id }, { available: 0 });
  await place(input, "retry").expect(409);
  expect(await Order.countDocuments()).toBe(count);
  expect((await Balance.findById(before.id)).available).toBe(before.available);
  expect((await http(buyer, "get", "/cart")).items).toHaveLength(2);
  await Balance.updateOne({ _id: stock._id }, { available: stock.available });
  const results = await Promise.all([
    place(input, "retry").expect(201),
    place(input, "retry").expect(201),
  ]);
  const result = results[0].body.data;
  expect(results[1].body.data).toEqual(result);
  expect(result.orderIds).toHaveLength(2);
  expect(await Order.countDocuments()).toBe(count + 2);
  expect((await http(buyer, "get", "/cart")).items).toHaveLength(0);
  await place({ ...input, version: input.version + 1 }, "retry").expect(409);
  const [id, otherId] = result.orderIds;
  await http(other, "get", "/orders/" + id, 404);
  await http(owner, "get", base + "/orders/" + otherId, 404);
  await http(buyer, "get", "/orders/" + id + "/invoice", 409);
  await http(owner, "patch", base + "/orders/" + id + "/status", 409, {
    status: "PACKED",
  });
  const cancelled = await cancel(id, "cancel").expect(200);
  expect(cancelled.body.data.orderIds.sort()).toEqual(
    [...result.orderIds].sort(),
  );
  expect((await cancel(id, "cancel").expect(200)).body.data).toEqual(
    cancelled.body.data,
  );
  await cancel(otherId, "cancel").expect(409);
  expect((await Balance.findById(before.id)).available).toBe(before.available);
});
test("worker and buyer cancellation release a hold only once", async () => {
  await add(first);
  const result = (await place(await preview()).expect(201)).body.data;
  const id = result.orderIds[0];
  expect(await expireHolds()).toBe(0);
  await Checkout.updateOne(
    { _id: result.checkoutId },
    { expiresAt: new Date(0) },
  );
  const [expired, response] = await Promise.all([expireHolds(), cancel(id)]);
  expect([expired, response.status]).toEqual(expired ? [1, 409] : [0, 200]);
  expect(await expireHolds()).toBe(0);
  expect(
    await Movement.countDocuments({ operation: id, kind: "RELEASE" }),
  ).toBe(1);
  expect((await Order.findById(id)).status).toBe("CANCELLED");
});
test("paid cancellation opens one refund and sibling order can ship with immutable snapshots", async () => {
  await add(first);
  await add(second);
  const result = (await place(await preview()).expect(201)).body.data;
  const payment = await paidFixture(result);
  const [id, sibling] = result.orderIds;
  const order = "/orders/" + id;
  await cancel(sibling, "paid").expect(200);
  await cancel(sibling, "paid").expect(200);
  expect(await Refund.countDocuments({ order: sibling })).toBe(1);
  expect((await Payment.findById(payment.id)).refundable).toBe(
    result.total - 206,
  );
  await http(
    buyer,
    "patch",
    "/users/me/addresses/" + destination.addressId,
    200,
    { city: "Delhi" },
  );
  await Variant.updateOne({ _id: first._id }, { price: 25000 });
  const invoice = await http(buyer, "get", order + "/invoice");
  expect(invoice).toMatchObject({
    address: { city: "Pune" },
    paymentReference: result.checkoutId,
    lines: [{ unitPrice: 24900 }],
  });
  expect(invoice.lines[0]).not.toHaveProperty("warehouse");
  const shipment = { provider: "Local", tracking: "123" };
  await http(owner, "post", base + order + "/shipments", 409, shipment);
  await http(owner, "patch", base + order + "/status", 200, {
    status: "PACKED",
  });
  await cancel(id).expect(409);
  const sent = await http(
    owner,
    "post",
    base + order + "/shipments",
    201,
    shipment,
  );
  await http(owner, "post", base + order + "/shipments", 409, shipment);
  const path = base + "/shipments/" + sent.id;
  await http(owner, "patch", path, 200, { status: "IN_TRANSIT" });
  await http(owner, "patch", path, 200, { status: "DELIVERED" });
  await http(owner, "patch", path, 409, { status: "IN_TRANSIT" });
  expect(await http(buyer, "get", order + "/tracking")).toMatchObject({
    status: "DELIVERED",
  });
  expect(
    await http(
      buyer,
      "get",
      "/orders?status=DELIVERED&checkoutId=" + result.checkoutId,
    ),
  ).toMatchObject([{ id }]);
  expect(
    await http(owner, "get", base + "/orders?status=DELIVERED"),
  ).toMatchObject([{ id }]);
  expect(
    await Movement.countDocuments({ operation: id, kind: "DISPATCH" }),
  ).toBe(1);
  const { version } = await http(buyer, "get", "/cart");
  const cart = await http(buyer, "post", order + "/reorder", 200, { version });
  expect(cart.stores[0].lines[0].unitPrice).toBe(25000);
  await Variant.updateOne({ _id: first._id }, { price: first.price });
});

test("two buyers preview the last unit, only the winner gets a hold, and expiry restores it", async () => {
  const stock = await Balance.findOne({ variant: second.id });
  await Balance.updateOne({ _id: stock.id }, { available: 1 });
  await add(second);
  await http(other, "post", "/cart/items", 201, {
    variantId: second.id,
    quantity: 1,
  });
  await http(other, "post", "/checkout/preview", 404, destination);
  const shipping = {
    shippingOption: "STANDARD",
    addressId: (await http(other, "post", "/users/me/addresses", 201, address))
      .id,
  };
  const { version, fingerprint } = await http(
    other,
    "post",
    "/checkout/preview",
    200,
    shipping,
  );
  const input = await preview();
  const results = await Promise.all([
    place(input, "race"),
    api
      .post("/api/v1/orders")
      .set("Authorization", "Bearer " + other.token)
      .set("Idempotency-Key", "race")
      .send({ ...shipping, version, fingerprint }),
  ]);
  expect(results.map((row) => row.status).sort()).toEqual([201, 409]);
  const winner = results.find((row) => row.status === 201).body.data;
  expect(await Balance.findById(stock.id)).toMatchObject({
    available: 0,
    reserved: 1,
  });
  expect(await expireHolds(new Date(winner.expiresAt))).toBe(1);
  expect(await Balance.findById(stock.id)).toMatchObject({
    available: 1,
    reserved: 0,
  });
  expect((await Checkout.findById(winner.checkoutId)).status).toBe("CANCELLED");
  await Balance.updateOne({ _id: stock.id }, { available: stock.available });
});

test("buyers can recover a cart after retirement without losing other lines", async () => {
  const retired = await Variant.create({
    store: first.store,
    product: first.product,
    sku: "RETIRED",
    label: "Old",
    price: 90,
  });
  const saved = await add(retired);
  await add(first);
  await http(
    owner,
    "delete",
    base + "/products/" + first.product + "/variants/" + retired.id,
    204,
  );
  const { body } = await api
    .get("/api/v1/cart")
    .set("Authorization", "Bearer " + buyer.token)
    .expect(409);
  expect(body.error).toMatchObject({
    code: "UNAVAILABLE_LINE",
    fields: [saved.items[0].id],
  });
  await http(buyer, "delete", "/cart/items/" + body.error.fields[0], 204);
  expect((await http(buyer, "get", "/cart")).items).toMatchObject([
    { variantId: first.id },
  ]);
});

test("checkout rejects eleven stores while the cart stays editable", async () => {
  const source = await Product.findById(first.product);
  const items = [];
  for (let i = 0; i < 11; i++) {
    const store = await Store.create({
      owner: owner.id,
      name: "Shop " + i,
      slug: "shop-" + i,
      status: "ACTIVE",
      shippingFee: 0,
    });
    const product = await Product.create({
      store: store.id,
      category: source.category,
      brand: source.brand,
      name: "Notebook",
      description: "Paper",
      taxBps: 0,
    });
    const variant = await Variant.create({
      product: product.id,
      store: store.id,
      sku: "ONE",
      label: "Book",
      price: 100,
    });
    const warehouse = await Warehouse.create({
      ...address,
      name: "Main",
      store: store.id,
    });
    await Balance.create({
      store: store.id,
      warehouse: warehouse.id,
      variant: variant.id,
      available: 1,
    });
    items.push({ variantId: variant.id, quantity: 1 });
  }
  const { version } = await http(buyer, "get", "/cart");
  const cart = await http(buyer, "post", "/cart/merge", 200, {
    version,
    items,
  });
  await http(buyer, "post", "/checkout/preview", 422, destination);
  await http(buyer, "delete", "/cart/items/" + cart.items[0].id, 204);
  expect(
    (await http(buyer, "post", "/checkout/preview", 200, destination)).stores,
  ).toHaveLength(10);
});

test("pending units accumulate per buyer and variant until cancellation, confirmation or expiry", async () => {
  const variant = await Variant.create({
    store: first.store,
    product: first.product,
    sku: "BULK",
    label: "Bulk",
    price: 10,
  });
  const warehouse = await Warehouse.findOne({ store: first.store });
  const stock = await Balance.create({
    store: first.store,
    warehouse: warehouse._id,
    variant: variant._id,
    available: 4000,
  });
  await add(variant, 600);
  const initial = (await place(await preview()).expect(201)).body.data;
  await add(variant, 399);
  const input = await preview();
  const attempts = await Promise.all([
    place(input, "bulk-a"),
    place(input, "bulk-b"),
  ]);
  expect(attempts.map((response) => response.status).sort()).toEqual([
    201, 409,
  ]);
  const winner = attempts.findIndex((response) => response.status === 201);
  const limit = attempts[winner].body.data;
  expect(
    (await place(input, winner === 0 ? "bulk-a" : "bulk-b").expect(201)).body
      .data,
  ).toEqual(limit);
  expect((await Balance.findById(stock.id)).reserved).toBe(999);

  await add(first);
  await preview();
  await add(variant);
  const blocked = await api
    .post("/api/v1/checkout/preview")
    .set("Authorization", "Bearer " + buyer.token)
    .send(destination)
    .expect(409);
  expect(blocked.body.error.code).toBe("UNPAID_HOLD_LIMIT");
  const denied = await place({ ...input, version: input.version + 3 }).expect(
    409,
  );
  expect(denied.body.error.code).toBe("UNPAID_HOLD_LIMIT");
  expect((await Balance.findById(stock.id)).reserved).toBe(999);

  await http(other, "delete", "/cart", 204);
  await http(other, "post", "/cart/items", 201, {
    variantId: variant.id,
    quantity: 999,
  });
  const otherAddress = await http(
    other,
    "post",
    "/users/me/addresses",
    201,
    address,
  );
  await http(other, "post", "/checkout/preview", 200, {
    ...destination,
    addressId: otherAddress.id,
  });

  await cancel(initial.orderIds[0]).expect(200);
  await preview();
  await http(buyer, "delete", "/cart", 204);
  await add(variant, 999);
  await http(buyer, "post", "/checkout/preview", 409, destination);
  await paidFixture(limit);
  const last = (await place(await preview()).expect(201)).body.data;
  await add(variant);
  await http(buyer, "post", "/checkout/preview", 409, destination);
  await expireHolds(new Date(last.expiresAt));
  await preview();
  expect((await Balance.findById(stock.id)).reserved).toBe(399);
});
