const { db, random } = require("./env");
const request = require("supertest");
const mongoose = require("mongoose");
const argon2 = require("argon2");
const { app } = require("../dist/app");
const { connect, disconnect } = require("../dist/platform/database");
const { User } = require("../dist/platform/models");
const { seedAccess } = require("../dist/modules/access/bootstrap");
const api = request(app);
const password = random();
const objectId = (id) => new mongoose.Types.ObjectId(id);
async function http(actor, method, path, status = 200, body) {
  const req = api[method]("/api/v1" + path);
  if (actor) req.set("Authorization", "Bearer " + actor.token);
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
  return result.body.data;
}
async function identity(name) {
  const email = name + "@example.test";
  if (name === "admin") await seedAccess(email, password);
  else
    await User.create({
      name,
      email,
      passwordHash: await argon2.hash(password),
      verifiedAt: new Date(),
    });
  const { accessToken } = await http(null, "post", "/auth/login", 200, {
    email,
    password,
  });
  return { token: accessToken, id: (await User.findOne({ email })).id };
}

module.exports = {
  db,
  api,
  password,
  objectId,
  identity,
  http,
  connect,
  disconnect,
};
