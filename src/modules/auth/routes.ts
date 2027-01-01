import { readRefresh, logoutResponse } from "./browser";
import argon2 from "argon2";
import { z } from "zod";
import { Request } from "express";
import { active, Session, Token, User, Account } from "../../platform/models";
import { empty, field, route } from "../../platform/http";
import { ApiError, requireValue } from "../../platform/errors";
import { digest, seal } from "../../platform/secrets";
import { authenticate } from "../access/policy";
import { authenticator, checkCode, checkPassword, profile } from "./proof";
import {
  createSession,
  challenge,
  credentials,
  minutes,
  sendToken,
  revokeAll,
  consume,
} from "./tokens";

const email = z.email().max(254).toLowerCase();
const password = z.string().min(12).max(128);
const token = z.string().regex(/^[0-9a-f]{64}$/);
const code = z.string().regex(/^\d{6}$/);
const device = (req: Request) =>
  req.get("user-agent")?.trim().slice(0, 256) || "Unknown";
const invalidRefresh = () => new ApiError(401, "INVALID_REFRESH");
const accepted = { status: 202, data: { accepted: true } };
const done = { status: 204 };

route(
  "post",
  "/auth/register",
  "public",
  z.strictObject({ name: field(), email, password }),
  async (input) => {
    const account = await User.create({
      name: input.name,
      email: input.email,
      passwordHash: await argon2.hash(input.password),
    });
    await sendToken(account, "VERIFY");
    return { status: 201, data: profile(account) };
  },
);

route(
  "post",
  "/auth/login",
  "public",
  z.strictObject({ email, password }),
  async (input, { req }) => {
    const account = await User.findOne({
      email: input.email,
      ...active,
    }).select("+passwordHash +totpCipher");
    if (
      !account ||
      !(await argon2.verify(account.passwordHash, input.password))
    )
      throw new ApiError(401, "INVALID_CREDENTIALS");
    if (!account.verifiedAt) throw new ApiError(403, "VERIFY_EMAIL_FIRST");
    if (account.totpCipher)
      return {
        status: 202,
        data: { challengeToken: await challenge(account) },
      };
    return createSession(account, device(req));
  },
);

route("post", "/auth/logout", "self", empty, async (_, { req, session }) => {
  await Session.updateOne({ _id: session._id }, { revokedAt: new Date() });
  return logoutResponse(req, { session: session.id });
});
route(
  "post",
  "/auth/logout-all",
  "self",
  empty,
  async (_, { req, account }) => {
    await revokeAll(account);
    return logoutResponse(req, { user: account.id });
  },
);
route("post", "/auth/refresh-token", "public", empty, async (_, { req }) => {
  const refreshToken = readRefresh(req);
  const now = new Date();
  const previous = await Token.findOne({
    digest: digest(refreshToken),
    purpose: "REFRESH",
    expiresAt: { $gt: now },
  });
  if (!previous?.session) throw invalidRefresh();
  const filter = {
    _id: previous.session,
    user: previous.user,
    expiresAt: { $gt: now },
    revokedAt: null,
  };
  if (previous.usedAt) {
    await Session.updateOne(filter, { revokedAt: now });
    return { status: 401, failure: invalidRefresh() };
  }
  const session = await Session.findOneAndUpdate(filter, { lastUsedAt: now });
  const account = await User.findOne({ _id: previous.user, ...active });
  if (!session || !account) throw invalidRefresh();
  previous.usedAt = now;
  await previous.save();
  return credentials(account, session);
});
route(
  "post",
  "/auth/verify-email",
  "public",
  z.strictObject({ token, password }),
  async (input) => {
    const account = await consume(input.token, "VERIFY");
    await checkPassword(account, input.password);
    await revokeAll(account);
    account.verifiedAt = new Date();
    await account.save();
    return { status: 200, data: { verified: true } };
  },
);
route(
  "post",
  "/auth/resend-verification",
  "public",
  z.strictObject({ email }),
  async (input) => {
    const account = await User.findOne({
      email: input.email,
      ...active,
      verifiedAt: null,
    });
    if (account) await sendToken(account, "VERIFY");
    return accepted;
  },
);
route(
  "post",
  "/auth/forgot-password",
  "public",
  z.strictObject({ email }),
  async (input) => {
    const account = await User.findOne({ email: input.email, ...active });
    if (account) await sendToken(account, "RESET");
    return accepted;
  },
);
async function replacePassword(account: Account, next: string) {
  account.passwordHash = await argon2.hash(next);
  account.pendingTotpCipher = undefined;
  account.pendingUntil = undefined;
  await account.save();
  await revokeAll(account);
  return done;
}
route(
  "post",
  "/auth/reset-password",
  "public",
  z.strictObject({ token, newPassword: password }),
  async (input) => {
    return replacePassword(
      await consume(input.token, "RESET"),
      input.newPassword,
    );
  },
);
route(
  "put",
  "/auth/change-password",
  "self",
  z.strictObject({ currentPassword: password, newPassword: password }),
  async (input, { account }) => {
    await checkPassword(account, input.currentPassword);
    return replacePassword(account, input.newPassword);
  },
);

route(
  "post",
  "/auth/2fa/enable",
  "self",
  z.strictObject({ password }),
  async (input, { account }) => {
    await checkPassword(account, input.password);
    if (account.totpCipher) throw new ApiError(409, "ALREADY_ENABLED");
    const totp = authenticator(account);
    account.pendingTotpCipher = seal(totp.secret.base32);
    account.pendingUntil = minutes(10);
    await account.save();
    return { status: 201, data: { uri: totp.toString() } };
  },
);
route(
  "post",
  "/auth/2fa/verify",
  "public",
  z.strictObject({ code, challengeToken: token.optional() }),
  async (input, { req }) => {
    if (input.challengeToken) {
      const account = await consume(input.challengeToken, "LOGIN_2FA");
      checkCode(account, input.code);
      await account.save();
      return createSession(account, device(req));
    }
    const identity = await authenticate(req.get("authorization"), true);
    const account = requireValue<Account>(
      await User.findOne({
        _id: identity.account._id,
        pendingUntil: { $gt: new Date() },
      }).select("+pendingTotpCipher"),
      409,
      "NO_ENROLLMENT",
    );
    checkCode(account, input.code, account.pendingTotpCipher);
    account.totpCipher = account.pendingTotpCipher;
    account.pendingTotpCipher = undefined;
    account.pendingUntil = undefined;
    await account.save();
    await revokeAll(account);
    return { status: 200, data: { enabled: true } };
  },
);
route(
  "delete",
  "/auth/2fa",
  "self",
  z.strictObject({ password, code }),
  async (input, { account }) => {
    await checkPassword(account, input.password);
    checkCode(account, input.code);
    account.totpCipher = undefined;
    account.lastTotpStep = undefined;
    await account.save();
    await revokeAll(account);
    return done;
  },
);
