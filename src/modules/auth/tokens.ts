import type { Response } from "express";
import { issueCookies } from "./browser";
import { Role, Permission } from "../../platform/models";
import jwt from "jsonwebtoken";
import { Types } from "mongoose";
import {
  Account,
  Mail,
  Session,
  Token,
  User,
  active,
} from "../../platform/models";
import { digest, randomToken, seal } from "../../platform/secrets";
import { ApiError, requireValue } from "../../platform/errors";
import { config } from "../../platform/config";
import { jwtScope } from "../access/policy";

type Purpose = "VERIFY" | "RESET" | "REFRESH" | "LOGIN_2FA";
export const minutes = (count: number) => new Date(Date.now() + count * 60000);
async function issue(
  account: Account,
  purpose: Purpose,
  expiresAt: Date,
  session?: Types.ObjectId,
) {
  const token = randomToken();
  await Token.create({
    user: account._id,
    purpose,
    session,
    digest: digest(token),
    expiresAt,
  });
  return token;
}
export async function consume(raw: string, purpose: Purpose) {
  const token = await Token.findOneAndUpdate(
    {
      digest: digest(raw),
      purpose,
      usedAt: null,
      expiresAt: { $gt: new Date() },
    },
    { $set: { usedAt: new Date() } },
  );
  const status = purpose === "LOGIN_2FA" ? 401 : 422;
  const { user } = requireValue(token, status, "INVALID_TOKEN");
  return requireValue<Account>(
    await User.findOne({ _id: user, ...active }).select("+totpCipher"),
    status,
    "INVALID_TOKEN",
  );
}
export async function sendToken(account: Account, purpose: "VERIFY" | "RESET") {
  await lockAccount(account);
  await Token.updateMany(
    { user: account._id, purpose, usedAt: null },
    { usedAt: new Date() },
  );
  const token = await issue(
    account,
    purpose,
    minutes(purpose === "VERIFY" ? 1440 : 30),
  );
  const payloadCipher = seal(
    JSON.stringify({ email: account.email, token, purpose }),
  );
  await Mail.create({ payloadCipher, dueAt: new Date() });
}
// Serialize login and token issuance with account-wide revocation.
export async function lockAccount(account: Account) {
  const result = await User.updateOne(
    { _id: account._id, ...active, authVersion: account.authVersion },
    { $inc: { authVersion: 1 } },
  );
  if (!result.modifiedCount) throw new ApiError(409, "ACCOUNT_CHANGED");
}
export async function revokeAll(account: Account) {
  await lockAccount(account);
  await Session.updateMany(
    { user: account._id, revokedAt: null },
    { revokedAt: new Date() },
  );
  await Token.updateMany(
    {
      user: account._id,
      purpose: { $in: ["LOGIN_2FA", "RESET"] },
      usedAt: null,
    },
    { usedAt: new Date() },
  );
}
export async function challenge(account: Account) {
  await lockAccount(account);
  return issue(account, "LOGIN_2FA", minutes(5));
}
export async function createSession(account: Account, device: string) {
  await lockAccount(account);
  const session = await Session.create({
    user: account._id,
    device,
    expiresAt: minutes(30 * 1440),
    lastUsedAt: new Date(),
  });
  return credentials(account, session);
}
export async function credentials(
  account: Account,
  session: InstanceType<typeof Session>,
) {
  const refreshToken = await issue(
    account,
    "REFRESH",
    session.expiresAt,
    session._id,
  );
  const expiresAt = new Date(
    Math.min(minutes(15).getTime(), session.expiresAt.getTime()),
  );
  const accessToken = jwt.sign(
    { sid: session.id, exp: Math.floor(expiresAt.getTime() / 1000) },
    config.JWT_SECRET,
    { ...jwtScope, subject: account.id, algorithm: "HS256" },
  );
  const roles = await Role.find({
    _id: { $in: account.roles },
    deletedAt: null,
  });
  const permissions = await Permission.distinct("code", {
    _id: { $in: roles.flatMap((role) => role.permissions) },
  });
  return {
    status: 200,
    data: {
      accessToken,
      expiresAt,
      sessionId: session.id,
      user: {
        id: account.id,
        name: account.name,
        email: account.email,
        roles: roles.map((role) => role.name),
        permissions,
      },
    },
    afterCommit: (res: Response) =>
      issueCookies(res, refreshToken, session.expiresAt),
  };
}
