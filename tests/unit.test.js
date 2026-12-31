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

test("pricing rounds half up, assigns ties by variant and rejects overflow", () => {
  const { priceLines } = require("../dist/modules/cart/pricing");
  const item = { unitPrice: 1, quantity: 1, taxBps: 5000 };
  const result = priceLines(
    [
      { ...item, variant: "b" },
      { ...item, variant: "a" },
    ],
    5000,
    10,
  );
  expect(result).toMatchObject({
    subtotal: 2,
    discount: 1,
    tax: 1,
    total: 12,
    lines: [
      { discount: 0, tax: 1 },
      { discount: 1, tax: 0 },
    ],
  });
  expect(priceLines([item], 5000, 0).discount).toBe(1);
  expect(() =>
    priceLines(
      [{ ...item, unitPrice: Number.MAX_SAFE_INTEGER, quantity: 2 }],
      0,
      0,
    ),
  ).toThrow("amount out of range");
});
