import { z } from "zod";
import { Account, User, Role, Permission } from "../../platform/models";
import { page, view } from "../../platform/page";
import { ApiError, requireValue } from "../../platform/errors";
import {
  route,
  field,
  id,
  empty,
  pagination,
  partial,
} from "../../platform/http";
import { profile } from "../auth/proof";
import { revokeAll } from "../auth/tokens";
import { ensureAdministrator, rootName } from "./guard";

const list = z.strictObject(pagination);
const status = z.enum(["ACTIVE", "SUSPENDED"]);
const users = z.strictObject({
  ...pagination,
  status: status.optional(),
  email: z.email().max(254).toLowerCase().optional(),
});
const ids = (max: number) =>
  z
    .array(id)
    .max(max)
    .refine((values) => new Set(values).size === values.length);
const roleFields = {
  name: field().refine((name) => name.toLowerCase() !== rootName.toLowerCase()),
  permissionIds: ids(100),
};

route(
  "get",
  "/admin/users",
  "users.read",
  users,
  async (query, { res, account }) => {
    const filter = {
      ...(query.email && { email: query.email }),
      ...(query.status && { status: query.status }),
    };
    const rows = await page(
      query,
      res,
      "users:" + account.id,
      (where, sort, limit) =>
        User.find({ ...where, ...filter, deletedAt: null })
          .select("+totpCipher")
          .sort(sort)
          .limit(limit),
    );
    return { status: 200, data: rows.map(profile) };
  },
);
async function target(id?: string) {
  return requireValue<Account>(
    await User.findOne({ _id: id, deletedAt: null }).select("+totpCipher"),
  );
}
route(
  "get",
  "/admin/users/:id",
  "users.read",
  empty,
  async (_, { resourceId }) => ({
    status: 200,
    data: profile(await target(resourceId)),
  }),
);

async function protectRoot(
  actor: Account,
  user: Account,
  requested: string[] = [],
) {
  const root = await Role.findOne({ name: rootName, deletedAt: null });
  if (!root) return;
  const hasRoot = (a: Account) => a.roles.some((r) => r.equals(root._id));
  if (
    (hasRoot(user) || requested.some((r) => root._id.equals(r))) &&
    !hasRoot(actor)
  )
    throw new ApiError(403, "ADMIN_REQUIRED");
}
route(
  "patch",
  "/admin/users/:id/status",
  "users.write",
  z.strictObject({ status }),
  async (input, { resourceId, account }) => {
    const user = await target(resourceId);
    await protectRoot(account, user);
    if (user.status === "ACTIVE" && input.status === "SUSPENDED")
      await revokeAll(user);
    user.status = input.status;
    await user.save();
    await ensureAdministrator();
    return { status: 200, data: profile(user) };
  },
);
route(
  "patch",
  "/admin/users/:id/roles",
  "access.write",
  z.strictObject({ roleIds: ids(10) }),
  async ({ roleIds }, { resourceId, account }) => {
    const user = await target(resourceId);
    await protectRoot(account, user, roleIds);
    if (
      (await Role.countDocuments({
        _id: { $in: roleIds },
        deletedAt: null,
      })) !== roleIds.length
    )
      throw new ApiError(422, "INVALID_ROLE");
    user.set("roles", roleIds);
    await user.save();
    await ensureAdministrator();
    return { status: 200, data: profile(user) };
  },
);

route(
  "get",
  "/admin/permissions",
  "access.read",
  list,
  async (query, { res, account }) => {
    const rows = await page(
      query,
      res,
      "permissions:" + account.id,
      (where, sort, limit) =>
        Permission.find(where).sort(sort).limit(limit).lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);
route(
  "get",
  "/admin/roles",
  "access.read",
  list,
  async (query, { res, account }) => {
    const rows = await page(
      query,
      res,
      "roles:" + account.id,
      (where, sort, limit) =>
        Role.find({ ...where, deletedAt: null })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);
async function validatePermissions(values: string[]) {
  if (
    (await Permission.countDocuments({ _id: { $in: values } })) !==
    values.length
  )
    throw new ApiError(422, "INVALID_PERMISSION");
}
route(
  "post",
  "/admin/roles",
  "access.write",
  z.strictObject(roleFields),
  async ({ name, permissionIds }) => {
    await validatePermissions(permissionIds);
    const role = await Role.create({ name, permissions: permissionIds });
    return { status: 201, data: view(role.toObject()) };
  },
);
async function editableRole(resourceId?: string) {
  const role = await Role.findOne({ _id: resourceId, deletedAt: null });
  if (!role) throw new ApiError(404, "NOT_FOUND");
  if (role.name === rootName) throw new ApiError(409, "PROTECTED_ROLE");
  return role;
}
route(
  "patch",
  "/admin/roles/:id",
  "access.write",
  partial(roleFields),
  async ({ name, permissionIds }, { resourceId }) => {
    const role = await editableRole(resourceId);
    if (name) role.name = name;
    if (permissionIds) {
      await validatePermissions(permissionIds);
      role.set("permissions", permissionIds);
    }
    await role.save();
    return { status: 200, data: view(role.toObject()) };
  },
);
route(
  "delete",
  "/admin/roles/:id",
  "access.write",
  empty,
  async (_, { resourceId }) => {
    const role = await editableRole(resourceId);
    if (await User.exists({ deletedAt: null, roles: role._id }))
      throw new ApiError(409, "ROLE_ASSIGNED");
    role.deletedAt = new Date();
    await role.save();
    await ensureAdministrator();
    return { status: 204 };
  },
);
