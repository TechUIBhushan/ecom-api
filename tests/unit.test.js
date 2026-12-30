const { random } = require("./env");
const { seal, open } = require("../dist/platform/secrets");
const { Role, User } = require("../dist/platform/models");
test("encrypted values round trip and use fresh nonces", () => {
  const data = random();
  expect(open(seal(data))).toBe(data);
  expect(seal(data)).not.toBe(seal(data));
});
test("models enforce role bounds, email syntax and status", async () => {
  const role = new Role({
    name: "role",
    permissions: Array(101).fill("abcdef123456abcdef123456"),
  });
  await expect(role.validate()).rejects.toHaveProperty("errors.permissions");
  const user = new User({
    name: "Name",
    passwordHash: random(),
    status: "other",
    email: "bad",
  });
  await expect(user.validate()).rejects.toMatchObject({
    errors: { email: expect.anything(), status: expect.anything() },
  });
});
