import { timestamps } from "../../platform/http";
import { z } from "zod";
import {
  route,
  field,
  empty,
  partial,
  id,
  pagination,
} from "../../platform/http";
import { page, view } from "../../platform/page";
import { ApiError, requireValue } from "../../platform/errors";
import { active, User } from "../../platform/models";
import { Store, Staff, staffRoles, storeStates, slugPattern } from "./models";
import { Product } from "../catalog/models";
import { dashboard, hasOpenOrders, hasStock } from "./commerce";

const slug = field().regex(slugPattern);
const publicStore = z.object({
  ...timestamps,
  status: z.literal("ACTIVE"),
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  shippingFee: z.int(),
});
const storeFields = { name: field(), slug, shippingFee: z.int().nonnegative() };
const base = "/stores/:storeId";
const staffPath = base + "/staff";
const role = z.enum(staffRoles);
const published = { status: "ACTIVE", deletedAt: null } as const;

route(
  "get",
  "/users/me/stores",
  "self",
  z.strictObject({ ...pagination, storeId: id.optional() }),
  async (query, { account, res }) => {
    const memberships = await Staff.find({
      user: account._id,
      deletedAt: null,
      ...(query.storeId && { store: query.storeId }),
    })
      .select("store role")
      .lean();
    const roles = new Map(
      memberships.map((member) => [String(member.store), member.role]),
    );
    const stores = await page(
      query,
      res,
      "managed:" + account.id,
      (where, sort, limit) =>
        Store.find({
          deletedAt: null,
          $and: [
            where,
            {
              $or: [
                { owner: account._id },
                { _id: { $in: [...roles.keys()] } },
              ],
            },
            ...(query.storeId ? [{ _id: query.storeId }] : []),
          ],
        })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    return {
      status: 200,
      data: stores.map((store) => ({
        ...view(store),
        role: store.owner.equals(account._id)
          ? "OWNER"
          : roles.get(String(store._id)),
      })),
    };
  },
);

route(
  "post",
  "/stores",
  "self",
  z.strictObject(storeFields),
  async (input, { account }) => {
    // A simultaneous profile deletion must conflict with taking ownership.
    const result = await User.updateOne(
      { _id: account._id, ...active },
      { $inc: { __v: 1 } },
      { timestamps: false },
    );
    if (!result.matchedCount) throw new ApiError(403, "ACCOUNT_UNAVAILABLE");
    const store = await Store.create({ ...input, owner: account._id });
    return { status: 201, data: view(store.toObject()) };
  },
);
route(
  "get",
  "/stores",
  "public",
  z.strictObject({ ...pagination, slug: slug.optional() }),
  async (query, { res }) => {
    const rows = await page(query, res, "stores", (where, sort, limit) =>
      Store.find({
        ...where,
        ...published,
        ...(query.slug && { slug: query.slug }),
      })
        .select("-owner")
        .sort(sort)
        .limit(limit)
        .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
  false,
  z.array(publicStore),
);
route(
  "get",
  base,
  "public",
  empty,
  async (_, { req }) => {
    const store = await Store.findOne({ _id: req.params.storeId, ...published })
      .select("-owner")
      .lean();
    return { status: 200, data: view(requireValue(store)) };
  },
  false,
  publicStore,
);
route(
  "patch",
  base,
  "store.owner",
  partial(storeFields),
  async (input, { store }) => {
    store.set(input);
    await store.save();
    return { status: 200, data: view(store.toObject()) };
  },
);
route("delete", base, "store.owner", empty, async (_, { store }) => {
  if (
    (await Product.exists({ store: store._id, deletedAt: null })) ||
    (await hasStock(store._id)) ||
    (await hasOpenOrders(store._id))
  )
    throw new ApiError(409, "STORE_IN_USE");
  store.deletedAt = new Date();
  await store.save();
  await Staff.updateMany(
    { store: store._id, deletedAt: null },
    { deletedAt: store.deletedAt },
  );
  return { status: 204 };
});
route(
  "get",
  staffPath,
  "store.owner",
  z.strictObject({ ...pagination, role: role.optional() }),
  async (query, { store, res }) => {
    const rows = await page(
      query,
      res,
      "staff:" + store.id,
      (where, sort, limit) =>
        Staff.find({
          ...where,
          store: store._id,
          deletedAt: null,
          ...(query.role && { role: query.role }),
        })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);
route(
  "post",
  staffPath,
  "store.owner",
  z.strictObject({ userId: id, role }),
  async (input, { store }) => {
    if (store.owner.equals(input.userId))
      throw new ApiError(409, "ALREADY_OWNER");
    const user = await User.updateOne(
      { _id: input.userId, ...active, verifiedAt: { $ne: null } },
      { $inc: { __v: 1 } },
      { timestamps: false },
    );
    if (!user.matchedCount) throw new ApiError(404, "USER_NOT_FOUND");
    const member = await Staff.create({
      user: input.userId,
      role: input.role,
      store: store._id,
    });
    return { status: 201, data: view(member.toObject()) };
  },
);
route(
  "patch",
  staffPath + "/:userId",
  "store.owner",
  z.strictObject({ role }),
  async (input, { store, req }) => {
    const member = await Staff.findOneAndUpdate(
      { store: store._id, user: req.params.userId, deletedAt: null },
      { $set: input },
      { returnDocument: "after" },
    ).lean();
    return { status: 200, data: view(requireValue(member)) };
  },
);
route(
  "delete",
  staffPath + "/:userId",
  "store.owner",
  empty,
  async (_, { store, req }) => {
    requireValue(
      await Staff.findOneAndUpdate(
        { store: store._id, user: req.params.userId, deletedAt: null },
        { deletedAt: new Date() },
      ),
    );
    return { status: 204 };
  },
);
const range = z.strictObject({ from: z.iso.datetime(), to: z.iso.datetime() });
route(
  "get",
  base + "/dashboard",
  "store.manager",
  range,
  async (query, { store }) => {
    const from = new Date(query.from),
      to = new Date(query.to);
    if (from >= to) throw new ApiError(422, "INVALID_RANGE");
    return { status: 200, data: await dashboard(store._id, from, to) };
  },
);
route(
  "get",
  "/admin/stores",
  "stores.read",
  z.strictObject({ ...pagination, status: z.enum(storeStates).optional() }),
  async (query, { res, account }) => {
    const rows = await page(
      query,
      res,
      "admin/stores:" + account.id,
      (where, sort, limit) =>
        Store.find({
          ...where,
          deletedAt: null,
          ...(query.status && { status: query.status }),
        })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);
route(
  "patch",
  "/admin/stores/:id/status",
  "stores.write",
  z.strictObject({ status: z.enum(["ACTIVE", "SUSPENDED"]) }),
  async ({ status }, { resourceId }) => {
    const store = await Store.findOne({ _id: resourceId, deletedAt: null });
    if (!store) throw new ApiError(404, "STORE_NOT_FOUND");
    if (store.status === status) throw new ApiError(409, "INVALID_TRANSITION");
    store.status = status;
    await store.save();
    return { status: 200, data: view(store.toObject()) };
  },
);
