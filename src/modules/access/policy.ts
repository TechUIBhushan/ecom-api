import jwt from "jsonwebtoken";
import { config } from "../../platform/config";
import {
  Account,
  active,
  Permission,
  Role,
  Session,
  User,
} from "../../platform/models";
import { ApiError, requireValue } from "../../platform/errors";

export const permissions = [
  "users.read",
  "users.write",
  "access.read",
  "access.write",
  "catalog.write",
  "stores.read",
  "stores.write",
  "orders.read",
  "reviews.write",
  "reports.read",
  "audit.read",
] as const;
export type PermissionCode = (typeof permissions)[number];
export const jwtScope = { issuer: "ecom-api", audience: "ecom-client" };

export async function authenticate(header: string | undefined, write: boolean) {
  const raw = header?.match(/^Bearer (\S+)$/i)?.[1];
  if (!raw) throw new ApiError(401, "AUTH_REQUIRED");
  let claims;
  try {
    claims = jwt.verify(raw, config.JWT_SECRET, {
      ...jwtScope,
      algorithms: ["HS256"],
    });
  } catch {
    throw new ApiError(401, "INVALID_ACCESS_TOKEN");
  }
  if (
    typeof claims === "string" ||
    !claims.sub ||
    typeof claims.sid !== "string" ||
    !claims.exp
  )
    throw new ApiError(401, "INVALID_ACCESS_TOKEN");
  const filter = {
    _id: claims.sid,
    user: claims.sub,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  };
  const session = write
    ? await Session.findOneAndUpdate(filter, {
        $set: { lastUsedAt: new Date() },
      })
    : await Session.findOne(filter);
  if (!session) throw new ApiError(401, "SESSION_EXPIRED");
  const account = requireValue<Account>(
    await User.findOne({
      _id: claims.sub,
      verifiedAt: { $ne: null },
      ...active,
    }).select("+totpCipher"),
    401,
    "ACCOUNT_UNAVAILABLE",
  );
  return { account, session };
}
export async function authorize(account: Account, permission: PermissionCode) {
  const roles = await Role.find({
    _id: { $in: account.roles },
    deletedAt: null,
  });
  const allowed = await Permission.exists({
    code: permission,
    _id: { $in: roles.flatMap((role) => role.permissions) },
  });
  if (!allowed || !account.verifiedAt) throw new ApiError(403, "FORBIDDEN");
}
