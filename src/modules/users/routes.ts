import { Store, Staff } from "../stores/models";
import { ApiError } from "../../platform/errors";
import { z } from "zod";
import { Address, Session } from "../../platform/models";
import { route, field, empty, partial, pagination } from "../../platform/http";
import { page, view } from "../../platform/page";
import { requireValue } from "../../platform/errors";
import { checkPassword, checkCode, profile } from "../auth/proof";
import { revokeAll } from "../auth/tokens";
import { ensureAdministrator } from "../access/guard";

route("get", "/users/me", "self", empty, async (_, { account }) => ({
  status: 200,
  data: profile(account),
}));
route(
  "patch",
  "/users/me",
  "self",
  z.strictObject({ name: field() }),
  async ({ name }, { account }) => {
    account.name = name;
    await account.save();
    return { status: 200, data: profile(account) };
  },
);
route(
  "delete",
  "/users/me",
  "self",
  z.strictObject({
    password: z.string().max(128),
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
  }),
  async (input, { account }) => {
    await checkPassword(account, input.password);
    if (account.totpCipher) checkCode(account, input.code);
    if (await Store.exists({ owner: account._id, deletedAt: null }))
      throw new ApiError(409, "STORE_OWNER");
    await Staff.updateMany(
      { user: account._id, deletedAt: null },
      { deletedAt: new Date() },
    );
    await revokeAll(account);
    account.deletedAt = new Date();
    await account.save();
    if (account.roles.length) await ensureAdministrator();
    await Address.updateMany(
      { user: account._id, deletedAt: null },
      { deletedAt: new Date() },
    );
    return { status: 204 };
  },
);
const list = z.strictObject(pagination);
route(
  "get",
  "/users/me/sessions",
  "self",
  list,
  async (query, { account, res }) => {
    const rows = await page(
      query,
      res,
      "sessions:" + account.id,
      (where, sort, limit) =>
        Session.find({
          ...where,
          user: account._id,
          expiresAt: { $gt: new Date() },
          revokedAt: null,
        })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);
route(
  "delete",
  "/users/me/sessions/:id",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    requireValue(
      await Session.findOneAndUpdate(
        { _id: resourceId, user: account._id, revokedAt: null },
        { revokedAt: new Date() },
      ),
    );
    return { status: 204 };
  },
);

const address = {
  recipient: field(),
  phone: field(24),
  line1: field(200),
  line2: z.string().trim().max(200).optional(),
  city: field(),
  region: field(),
  postalCode: field(16),
  country: z.string().regex(/^[A-Z]{2}$/),
};
const base = "/users/me/addresses";
route("get", base, "self", list, async (query, { account, res }) => {
  const rows = await page(
    query,
    res,
    "addresses:" + account.id,
    (where, sort, limit) =>
      Address.find({ ...where, user: account._id, deletedAt: null })
        .sort(sort)
        .limit(limit)
        .lean(),
  );
  return { status: 200, data: rows.map(view) };
});
route(
  "post",
  base,
  "self",
  z.strictObject(address),
  async (input, { account }) => {
    const doc = await Address.create({ ...input, user: account._id });
    return { status: 201, data: view(doc.toObject()) };
  },
);
route(
  "get",
  base + "/:id",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    const doc = await Address.findOne({
      _id: resourceId,
      user: account._id,
      deletedAt: null,
    }).lean();
    return { status: 200, data: view(requireValue(doc)) };
  },
);
route(
  "patch",
  base + "/:id",
  "self",
  partial(address),
  async (input, { account, resourceId }) => {
    const doc = await Address.findOneAndUpdate(
      { _id: resourceId, user: account._id, deletedAt: null },
      { $set: input },
      { returnDocument: "after" },
    ).lean();
    return { status: 200, data: view(requireValue(doc)) };
  },
);
route(
  "delete",
  base + "/:id",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    requireValue(
      await Address.findOneAndUpdate(
        { _id: resourceId, user: account._id, deletedAt: null },
        { deletedAt: new Date() },
      ),
    );
    return { status: 204 };
  },
);
