/** @jest-environment ./tests/environment.js */
jest.mock("mongoose", () => global.nativeMongoose);
const mongoose = require("mongoose");
const {
  db,
  api,
  password,
  objectId,
  identity,
  http,
  connect,
  disconnect,
} = require("./store-api");
const storeInput = (slug) => ({ name: "Shop", slug, shippingFee: 2500 });
const variant = { sku: "BLUE", label: "Blue", price: 12345 };
let admin, owner, staff, other, category, brand, product;
jest.setTimeout(30000);
async function createStore(actor, slug, approve = true) {
  const store = await http(actor, "post", "/stores", 201, storeInput(slug));
  if (approve) await statusChange(store.id, "ACTIVE");
  return "/stores/" + store.id;
}
const statusChange = (id, status) =>
  http(admin, "patch", "/admin/stores/" + id + "/status", 200, { status });

beforeAll(async () => {
  await connect();
  admin = await identity("admin");
  owner = await identity("owner");
  staff = await identity("staff");
  other = await identity("other");
  category = await http(admin, "post", "/categories", 201, {
    name: "Clothes",
    slug: "clothes",
  });
  brand = await http(admin, "post", "/brands", 201, {
    name: "Brand",
    slug: "brand",
  });
  product = {
    name: "Cotton shirt",
    description: "Soft weave",
    categoryId: category.id,
    brandId: brand.id,
    taxBps: 1200,
  };
});
afterAll(async () => {
  if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
  await disconnect();
});

test("approval gates publication and owner deletion, staff roles change immediately", async () => {
  const base = await createStore(owner, "pending", false);
  const id = base.split("/").pop();
  const memberships = "/users/me/stores?storeId=" + id;
  await http(null, "get", memberships, 401);
  await http(owner, "get", "/users/me/stores?limit=0", 400);
  expect(await http(owner, "get", memberships)).toMatchObject([
    { role: "OWNER", status: "PENDING" },
  ]);
  expect(await http(other, "get", memberships)).toEqual([]);
  await http(null, "get", base, 404);
  expect(await http(null, "get", "/stores?slug=pending")).toHaveLength(0);
  await http(owner, "patch", "/admin/stores/" + id + "/status", 403, {
    status: "ACTIVE",
  });
  expect(
    (await http(admin, "get", "/admin/stores?status=PENDING")).some(
      (row) => row.id === id,
    ),
  ).toBe(true);
  await http(owner, "delete", "/users/me", 409, { password });
  await http(owner, "patch", base, 200, { name: "New name" });
  await statusChange(id, "ACTIVE");
  expect((await http(null, "get", base)).name).toBe("New name");
  await http(owner, "post", base + "/staff", 201, {
    userId: staff.id,
    role: "CLERK",
  });
  await http(owner, "post", base + "/staff", 409, {
    userId: staff.id,
    role: "MANAGER",
  });
  await http(staff, "get", base + "/products");
  expect(await http(staff, "get", memberships)).toMatchObject([
    { role: "CLERK" },
  ]);
  await http(staff, "post", base + "/products", 403, product);
  await http(owner, "patch", base + "/staff/" + staff.id, 200, {
    role: "MANAGER",
  });
  expect(await http(owner, "get", base + "/staff?role=MANAGER")).toHaveLength(
    1,
  );
  await http(staff, "get", base + "/staff", 403);
  const item = await http(staff, "post", base + "/products", 201, product);
  await http(owner, "delete", base + "/staff/" + staff.id, 204);
  await http(staff, "get", base + "/products", 404);
  expect(await http(staff, "get", memberships)).toEqual([]);
  await http(owner, "delete", base, 409);
  await statusChange(id, "SUSPENDED");
  await http(null, "get", "/products/" + item.id, 404);
  expect(await http(null, "get", "/products?storeId=" + id)).toHaveLength(0);
  await http(owner, "post", base + "/products", 403, product);
  await statusChange(id, "ACTIVE");
  await http(owner, "delete", base + "/products/" + item.id, 204);
  await http(owner, "delete", base, 204);
  await http(null, "get", base, 404);
  await createStore(owner, "pending");
});

test("taxonomy permissions, valid references, partial indexes and rollback", async () => {
  const base = await createStore(owner, "taxonomy");
  for (const path of ["/categories", "/brands"]) {
    const data = { name: "Local", slug: "local" };
    await http(owner, "post", path, 403, data);
    const doc = await http(admin, "post", path, 201, data);
    await http(admin, "post", path, 409, data);
    expect(await http(null, "get", path + "?slug=local")).toHaveLength(1);
    await http(admin, "patch", path + "/" + doc.id, 200, { name: "Updated" });
    await http(admin, "delete", path + "/" + doc.id, 204);
    await http(null, "get", path + "/" + doc.id, 404);
    await http(admin, "post", path, 201, data);
  }
  await http(owner, "post", base + "/products", 422, {
    ...product,
    brandId: String(objectId()),
  });
  await http(owner, "post", base + "/products", 201, product);
  await http(admin, "delete", "/categories/" + category.id, 409);
  await http(null, "get", "/categories/" + category.id);
  await http(admin, "delete", "/brands/" + brand.id, 409);
});

test("manager uploads are decoded, published with the store and removed atomically", async () => {
  const base = await createStore(owner, "images", false);
  const item = await http(owner, "post", base + "/products", 201, product);
  const images = base + "/products/" + item.id + "/images";
  const content = require("node:fs").readFileSync(
    "media/item-1.webp",
    "base64",
  );
  const image = { content, alt: "Product photo" };
  // Two-frame 1 × 1 PNG.
  await http(owner, "post", images + "/upload", 422, {
    ...image,
    content:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAa0r2gQAAAAxJREFUeJxjYGD4DwABAwEACInC7AAAABpmY1RMAAAAAQAAAAEAAAABAAAAAAAAAAAAAAABAADwORxVAAAAEGZkQVQAAAACeJxjYGhgAAABBACBEMDovQAAAABJRU5ErkJggg==",
  });
  await api
    .post("/api/v1" + images + "/upload")
    .type("json")
    .send("{")
    .expect(401);
  await http(other, "post", images + "/upload", 404, image);
  await http(owner, "post", images + "/upload", 413, {
    ...image,
    content: Buffer.alloc(2 * 1024 * 1024 + 4).toString("base64"),
  });
  await http(owner, "post", images + "/upload", 422, {
    ...image,
    content: "dGVzdA==",
  });
  const saved = await http(owner, "post", images + "/upload", 201, image);
  await api.get(saved.url).expect(404);
  await statusChange(base.split("/").pop(), "ACTIVE");
  await api
    .get(saved.url)
    .expect(200)
    .expect("Content-Type", /image\/webp/);
  expect((await http(null, "get", "/products/" + item.id)).images).toEqual([
    saved,
  ]);
  await http(owner, "delete", images + "/" + saved.id, 204);
  await api.get(saved.url).expect(404);
});

test("tenant-scoped variants, safe integer prices and bounded images", async () => {
  const base = await createStore(owner, "shop");
  const rival = await createStore(other, "rival");
  const item = await http(owner, "post", base + "/products", 201, product);
  const path = base + "/products/" + item.id;
  const rivalPath = rival + "/products/" + item.id;
  await http(other, "patch", rivalPath, 404, { name: "Other" });
  await http(owner, "patch", path, 200, { description: "New" });
  await http(owner, "post", path + "/variants", 422, {
    ...variant,
    price: 1.5,
  });
  const sku = await http(owner, "post", path + "/variants", 201, variant);
  await http(owner, "post", path + "/variants", 409, variant);
  await http(other, "delete", rivalPath + "/variants/" + sku.id, 404);
  await http(owner, "patch", path + "/variants/" + sku.id, 200, { price: 10 });
  const image = { url: "https://example.test/shirt.jpg", alt: "Blue shirt" };
  const first = await http(owner, "post", path + "/images", 201, image);
  await http(other, "delete", rivalPath + "/images/" + first.id, 404);
  const detail = await http(null, "get", "/products/" + item.id);
  expect(detail.images[0].id).toBe(first.id);
  expect(detail.variants[0].price).toBe(10);
  await http(owner, "delete", path + "/images/" + first.id, 204);
  for (let i = 0; i < 10; i++)
    await http(owner, "post", path + "/images", 201, image);
  await http(owner, "post", path + "/images", 422, image);
  await http(owner, "delete", path + "/variants/" + sku.id, 204);
  expect(
    (await http(null, "get", "/products/" + item.id)).variants,
  ).toHaveLength(0);
  await http(owner, "post", path + "/variants", 201, variant);
  await http(owner, "delete", path, 204);
  await http(null, "get", "/products/" + item.id, 404);
  await http(owner, "post", path + "/variants", 404, variant);
});
test("text search combines filters with stable cursor ordering and hides pending catalogs", async () => {
  const base = await createStore(owner, "search");
  const hidden = await createStore(owner, "hidden", false);
  const data = { ...product, name: "Satin scarf" };
  for (const path of [base, base, hidden])
    await http(owner, "post", path + "/products", 201, data);
  const query =
    "/products?q=satin&sort=name&categoryId=" +
    category.id +
    "&brandId=" +
    brand.id;
  const result = await api.get("/api/v1" + query + "&limit=1").expect(200);
  const cursor = result.body.meta.nextCursor;
  expect(cursor).toBeTruthy();
  const second = await http(null, "get", query + "&cursor=" + cursor);
  expect(second).toHaveLength(1);
  expect(second[0].id).not.toBe(result.body.data[0].id);
  await http(null, "get", "/products?cursor=" + cursor, 400);
  expect(await http(owner, "get", hidden + "/products?q=satin")).toHaveLength(
    1,
  );
});
test("dashboard and verified reviews respect ownership, delivery, moderation and stock", async () => {
  const base = await createStore(owner, "review");
  const store = objectId(base.split("/").pop());
  const item = await http(owner, "post", base + "/products", 201, product);
  const path = base + "/products/" + item.id;
  const sku = await http(owner, "post", path + "/variants", 201, variant);
  const reviews = "/products/" + item.id + "/reviews";
  const data = { rating: 4, body: "Very comfortable" };
  const orders = mongoose.connection.collection("orders");
  const balances = mongoose.connection.collection("balances");
  const order = {
    user: objectId(other.id),
    store,
    lines: [{ product: objectId(item.id) }],
    total: 12345,
    createdAt: new Date("2026-01-02"),
  };
  await orders.insertOne({
    ...order,
    checkout: objectId(),
    status: "CANCELLED",
  });
  await http(other, "post", reviews, 403, data);
  await orders.insertOne({
    ...order,
    checkout: objectId(),
    status: "DELIVERED",
  });
  const review = await http(other, "post", reviews, 201, data);
  await http(other, "post", reviews, 409, data);
  await http(owner, "patch", "/reviews/" + review.id, 404, { rating: 1 });
  await http(other, "patch", "/reviews/" + review.id, 200, { rating: 5 });
  expect(await http(null, "get", reviews + "?rating=5")).toHaveLength(1);
  await http(admin, "patch", "/admin/reviews/" + review.id + "/status", 200, {
    status: "HIDDEN",
  });
  expect(await http(null, "get", reviews)).toHaveLength(0);
  const history = "/users/me/reviews";
  await http(null, "get", history, 401);
  await http(other, "get", history + "?limit=0", 400);
  expect(await http(owner, "get", history)).toEqual([]);
  expect(await http(other, "get", history + "?limit=1")).toMatchObject([
    { id: review.id, productName: item.name, status: "HIDDEN", rating: 5 },
  ]);
  await http(other, "delete", "/reviews/" + review.id, 204);
  expect(await http(other, "get", history)).toEqual([]);
  const replacement = await http(other, "post", reviews, 201, data);
  expect(replacement.status).toBe("HIDDEN");
  expect(await http(null, "get", reviews)).toHaveLength(0);
  await http(
    admin,
    "patch",
    "/admin/reviews/" + replacement.id + "/status",
    200,
    { status: "VISIBLE" },
  );
  expect(await http(null, "get", reviews)).toHaveLength(1);
  await balances.insertOne({
    store,
    variant: objectId(sku.id),
    available: 0,
    reserved: 1,
    inspection: 0,
    threshold: 2,
  });
  await http(owner, "delete", path + "/variants/" + sku.id, 409);
  await http(owner, "delete", path, 409);
  const range = "?from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z";
  expect(await http(owner, "get", base + "/dashboard" + range)).toEqual({
    orders: 2,
    netSales: 12345,
    lowStockCount: 1,
  });
});

test("catalog writes cannot leave a new product referencing retired taxonomy", async () => {
  const path = await createStore(owner, "race");
  const special = await http(admin, "post", "/brands", 201, {
    name: "Limited",
    slug: "limited",
  });
  const [create, retire] = await Promise.all([
    api
      .post("/api/v1" + path + "/products")
      .set("Authorization", "Bearer " + owner.token)
      .send({ ...product, brandId: special.id }),
    api
      .delete("/api/v1/brands/" + special.id)
      .set("Authorization", "Bearer " + admin.token),
  ]);
  expect([
    [201, 409],
    [422, 204],
  ]).toContainEqual([create.status, retire.status]);
  await http(
    null,
    "get",
    "/brands/" + special.id,
    create.status === 201 ? 200 : 404,
  );
});

test("optional catalog seed creates one public store and priced variant on repeat runs", async () => {
  const { seedCatalog } = require("../dist/modules/catalog/seed");
  await seedCatalog("admin@example.test");
  await seedCatalog("admin@example.test");
  const stores = await http(null, "get", "/stores?slug=sample-stationery");
  expect(stores).toHaveLength(1);
  const items = await http(null, "get", "/products?storeId=" + stores[0].id);
  expect(items).toHaveLength(1);
  const detail = await http(null, "get", "/products/" + items[0].id);
  expect(detail.variants.map((variant) => variant.price)).toEqual([24900]);
});

test("managers can retrieve active variant IDs before store approval", async () => {
  const base = await createStore(owner, "draft-store", false);
  await http(owner, "post", base + "/staff", 201, {
    userId: staff.id,
    role: "MANAGER",
  });
  const item = await http(owner, "post", base + "/products", 201, product);
  const variants = base + "/products/" + item.id + "/variants";
  const sku = await http(owner, "post", variants, 201, variant);
  await http(null, "get", "/products/" + item.id, 404);
  const [draft] = await http(staff, "get", base + "/products");
  expect(draft.variants.map((v) => v.id)).toEqual([sku.id]);
  await http(staff, "delete", variants + "/" + sku.id, 204);
  expect((await http(staff, "get", base + "/products"))[0].variants).toEqual(
    [],
  );
});

test("storefront seed preserves stock, prices and coupons on repeat runs", async () => {
  const { seedStorefront } = require("../dist/modules/catalog/storefront");
  const { Coupon } = require("../dist/modules/cart/models");
  const { Balance } = require("../dist/modules/inventory/models");
  const secrets = [password, password + "customer"];
  await seedStorefront(...secrets);
  await seedStorefront(...secrets);
  const [shop] = await http(null, "get", "/stores?slug=still-studio");
  const items = await http(null, "get", "/products?storeId=" + shop.id);
  expect(items).toHaveLength(4);
  const mug = items.find((item) => item.name === "Speckled mug");
  expect(mug.variants.map((row) => row.price)).toEqual([64900, 129800]);
  expect(mug.variants[0].inStock).toBe(true);
  expect(await Balance.findOne({ variant: mug.variants[0].id })).toMatchObject({
    available: 20,
  });
  expect(await Coupon.countDocuments({ store: shop.id })).toBe(1);
  await api
    .get(mug.images[0].url)
    .expect("Cross-Origin-Resource-Policy", "cross-origin")
    .expect(200);
});
