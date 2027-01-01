/** @jest-environment ./tests/environment.js */
jest.mock("mongoose", () => global.nativeMongoose);
const { db, random } = require("./env");
const request = require("supertest");
const mongoose = require("mongoose");
const { URI } = require("otpauth");
const { app } = require("../dist/app");
const { connect, disconnect, redis } = require("../dist/platform/database");
const { Mail } = require("../dist/platform/models");
const { seedAccess } = require("../dist/modules/access/bootstrap");
const { deliverNext } = require("../dist/modules/auth/mail");
const { open, throttleId } = require("../dist/platform/secrets");
const api = request(app),
  prefix = "/api/v1";
const password = random();
const email = () => random().slice(0, 16) + "@example.test";
jest.setTimeout(30000);
beforeAll(async () => {
  await connect();
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
  await disconnect();
});
async function call(method, path, status, body, accessToken) {
  const req = api[method](prefix + path);
  if (accessToken) req.set("Authorization", "Bearer " + accessToken);
  if (body) req.send(body);
  const result = await req;
  if (result.status !== status)
    throw Error(
      method +
        " " +
        path +
        " expected " +
        status +
        " got " +
        result.status +
        " " +
        result.body.error?.code,
    );
  if (status !== 204) expect(result.body.meta.requestId).toBeTruthy();
  return result.body.data;
}
async function message(address, purpose) {
  const jobs = await Mail.find().select("+payloadCipher").sort({ _id: -1 });
  return jobs
    .map((job) => JSON.parse(open(job.payloadCipher)))
    .find((m) => m.email === address && m.purpose === purpose);
}
async function register(address = email()) {
  const user = await call("post", "/auth/register", 201, {
    name: "Test",
    email: address,
    password,
  });
  expect(user.passwordHash).toBeUndefined();
  const { token } = await message(address, "VERIFY");
  await call("post", "/auth/verify-email", 200, { token, password });
  return user;
}
const login = (address, status = 200) =>
  call("post", "/auth/login", status, { email: address, password });

test("registration, SMTP, verification, password recovery and session invalidation", async () => {
  const address = email();
  await call("post", "/auth/register", 201, {
    name: "New",
    email: address,
    password,
  });
  const first = await message(address, "VERIFY");
  await login(address, 403);
  await deliverNext();
  expect(await message(address, "VERIFY")).toBeUndefined();
  await call("post", "/auth/resend-verification", 202, { email: address });
  await call("post", "/auth/verify-email", 422, {
    token: first.token,
    password,
  });
  const { token } = await message(address, "VERIFY");
  await call("post", "/auth/verify-email", 401, { token, password: random() });
  await call("post", "/auth/verify-email", 200, { token, password });
  await call("post", "/auth/verify-email", 422, { token, password });
  const { accessToken } = await login(address);
  await call("post", "/auth/forgot-password", 202, { email: address });
  const reset = await message(address, "RESET");
  const newPassword = random();
  await call("post", "/auth/reset-password", 204, {
    token: reset.token,
    newPassword,
  });
  await call("get", "/users/me", 401, null, accessToken);
  const updated = await call("post", "/auth/login", 200, {
    email: address,
    password: newPassword,
  });
  await call(
    "put",
    "/auth/change-password",
    204,
    { currentPassword: newPassword, newPassword: password },
    updated.accessToken,
  );
  await call("get", "/users/me", 401, null, updated.accessToken);
});
async function browserLogin(address) {
  const result = await api
    .post(prefix + "/auth/login")
    .send({ email: address, password })
    .expect(200);
  expect(result.body.data.refreshToken).toBeUndefined();
  expect(result.body.data.user.email).toBe(address);
  const cookies = result.headers["set-cookie"];
  expect(cookies[0]).toMatch(
    /^__Host-refresh=.*Path=\/.*HttpOnly; Secure; SameSite=Strict/,
  );
  expect(cookies[1]).toMatch(/^__Host-xsrf=.*Path=\/.*Secure; SameSite=Strict/);
  expect(cookies[1]).not.toContain("HttpOnly");
  return {
    cookie: cookies.map((c) => c.split(";")[0]).join("; "),
    csrf: cookies[1].split(";")[0].split("=")[1],
    access: result.body.data.accessToken,
  };
}
function refresh(browser) {
  return api
    .post(prefix + "/auth/refresh-token")
    .set("Cookie", browser.cookie)
    .set("X-XSRF-TOKEN", browser.csrf);
}
test("cookies require matching CSRF header and logout clears both", async () => {
  const user = await register();
  const browser = await browserLogin(user.email);
  await api
    .post(prefix + "/auth/refresh-token")
    .set("Cookie", browser.cookie)
    .expect(403);
  await refresh({ ...browser, csrf: random() }).expect(403);
  await refresh(browser).send({ refreshToken: random() }).expect(422);
  const result = await api
    .post(prefix + "/auth/logout")
    .set("Cookie", browser.cookie)
    .set("Authorization", "Bearer " + browser.access)
    .expect(204);
  expect(result.headers["set-cookie"]).toHaveLength(2);
  for (const cookie of result.headers["set-cookie"])
    expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  await refresh(browser).expect(401);
});
test("rotation commits family revocation on replay and leaves other sessions usable", async () => {
  const user = await register();
  const first = await browserLogin(user.email);
  const second = await login(user.email);
  const result = await refresh(first).expect(200);
  const next = result.body.data;
  expect(next.refreshToken).toBeUndefined();
  expect(result.headers["set-cookie"][0].split(";")[0]).not.toEqual(
    first.cookie.split(";")[0],
  );
  await refresh(first).expect(401);
  await call("get", "/users/me", 401, null, next.accessToken);
  await call("get", "/users/me", 200, null, second.accessToken);
  await call("post", "/auth/logout-all", 204, null, second.accessToken);
  await call("get", "/users/me", 401, null, second.accessToken);
});
test("TOTP enrollment, challenge and removal require fresh time steps", async () => {
  const user = await register();
  const loginOne = await login(user.email);
  const { uri } = await call(
    "post",
    "/auth/2fa/enable",
    201,
    { password },
    loginOne.accessToken,
  );
  const totp = URI.parse(uri);
  const now = Date.now();
  jest.spyOn(Date, "now").mockReturnValue(now);
  const generate = (offset) =>
    totp.generate({ timestamp: now + offset * 30000 });
  await call(
    "post",
    "/auth/2fa/verify",
    200,
    { code: generate(-1) },
    loginOne.accessToken,
  );
  const { challengeToken } = await login(user.email, 202);
  const { accessToken } = await call("post", "/auth/2fa/verify", 200, {
    challengeToken,
    code: generate(0),
  });
  await call("post", "/auth/2fa/verify", 401, {
    challengeToken,
    code: generate(0),
  });
  await call(
    "delete",
    "/auth/2fa",
    204,
    { password, code: generate(1) },
    accessToken,
  );
  await login(user.email);
});
test("address ownership, soft deletion, session management and profile deletion", async () => {
  const user = await register();
  const owner = await login(user.email);
  const other = await login((await register()).email);
  const base = "/users/me/addresses";
  const address = {
    recipient: "Buyer",
    phone: "12345678",
    line1: "A",
    city: "Pune",
    region: "MH",
    country: "IN",
    postalCode: "411001",
  };
  const row = await call("post", base, 201, address, owner.accessToken);
  await call("get", base + "/" + row.id, 404, null, other.accessToken);
  await call(
    "patch",
    base + "/" + row.id,
    200,
    { city: "Mumbai" },
    owner.accessToken,
  );
  expect((await call("get", base, 200, null, owner.accessToken))[0].city).toBe(
    "Mumbai",
  );
  await call("delete", base + "/" + row.id, 204, null, owner.accessToken);
  expect(await call("get", base, 200, null, owner.accessToken)).toHaveLength(0);
  await call("patch", "/users/me", 200, { name: "Renamed" }, owner.accessToken);
  expect(
    await call("get", "/users/me/sessions", 200, null, owner.accessToken),
  ).toHaveLength(1);
  const path = "/users/me/sessions/" + owner.sessionId;
  await call("delete", path, 404, null, other.accessToken);
  await call("delete", path, 204, null, owner.accessToken);
  await call(
    "delete",
    "/users/me",
    204,
    { password },
    (await login(user.email)).accessToken,
  );
  await login(user.email, 401);
  await call("post", "/auth/logout", 204, null, other.accessToken);
});
test("live role changes, protected last administrator, suspension and pagination", async () => {
  const root = email();
  await seedAccess(root, password);
  await seedAccess(root, random());
  const admin = (await login(root)).accessToken;
  const rootId = (await call("get", "/users/me", 200, null, admin)).id;
  const member = await register();
  const access = (await login(member.email)).accessToken;
  await call("get", "/admin/users", 403, null, access);
  const permissions = await call("get", "/admin/permissions", 200, null, admin);
  const permissionIds = [permissions.find((p) => p.code === "users.read").id];
  const role = await call(
    "post",
    "/admin/roles",
    201,
    { name: "Reader", permissionIds },
    admin,
  );
  await call("get", "/admin/roles", 200, null, admin);
  const path = "/admin/users/" + member.id;
  await call("patch", path + "/roles", 200, { roleIds: [role.id] }, admin);
  await call("get", path, 200, null, access);
  const first = await api
    .get(prefix + "/admin/users?limit=1")
    .set("Authorization", "Bearer " + access)
    .expect(200);
  const next = await call(
    "get",
    "/admin/users?limit=1&cursor=" + first.body.meta.nextCursor,
    200,
    null,
    access,
  );
  expect(next[0].id).not.toBe(first.body.data[0].id);
  await call(
    "patch",
    "/admin/roles/" + role.id,
    200,
    { permissionIds: [] },
    admin,
  );
  await call("get", path, 403, null, access);
  await call("delete", "/admin/roles/" + role.id, 409, null, admin);
  await call("patch", path + "/roles", 200, { roleIds: [] }, admin);
  await call("delete", "/admin/roles/" + role.id, 204, null, admin);
  await call(
    "patch",
    "/admin/users/" + rootId + "/status",
    409,
    { status: "SUSPENDED" },
    admin,
  );
  await call("patch", path + "/status", 200, { status: "SUSPENDED" }, admin);
  await call("get", "/users/me", 401, null, access);
});
test("strict input, error envelope, OpenAPI operation count and throttling", async () => {
  const response = await api
    .post(prefix + "/auth/login")
    .send({ email: { unexpected: 1 }, password })
    .expect(422);
  expect(response.body.error.code).toBe("INVALID_INPUT");
  const spec = await api.get("/openapi.json").expect(200);
  expect(Object.values(spec.body.paths).flatMap(Object.keys)).toHaveLength(131);
  const address = email();
  await redis.set(
    "auth:email:/auth/forgot-password:" + throttleId(address),
    "12",
    { EX: 60 },
  );
  await call("post", "/auth/forgot-password", 429, { email: address });
  await login(address, 401);
});

test("concurrent refresh has a single winner and revokes the reused family", async () => {
  const user = await register();
  const browser = await browserLogin(user.email);
  const rotate = () => refresh(browser);
  const results = await Promise.all([rotate(), rotate()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  const winner = results.find((r) => r.status === 200);
  await call("get", "/users/me", 401, null, winner.body.data.accessToken);
});

test("streamed non-JSON requests are rejected before routing", async () => {
  const req = api
    .post(prefix + "/auth/logout-all")
    .set("Content-Type", "text/plain");
  req.write("example");
  await req.expect(415);
});

test("older tabs cannot clear cookies for a newer session or another account", async () => {
  jest
    .spyOn(require("express").request, "ip", "get")
    .mockReturnValue("192.0.2.15");
  const user = await register();
  const older = await browserLogin(user.email);
  const newer = await browserLogin(user.email);
  const other = await browserLogin((await register()).email);
  for (const [endpoint, access] of [
    ["logout", older.access],
    ["logout-all", other.access],
  ]) {
    const result = await api
      .post(prefix + "/auth/" + endpoint)
      .set("Authorization", "Bearer " + access)
      .set("Cookie", newer.cookie)
      .expect(204);
    expect(result.headers["set-cookie"]).toBeUndefined();
  }
  await refresh(newer).expect(200);
});
