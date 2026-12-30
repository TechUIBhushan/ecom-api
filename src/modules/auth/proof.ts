import argon2 from "argon2";
import { Secret, TOTP } from "otpauth";
import { Account, User } from "../../platform/models";
import { open } from "../../platform/secrets";
import { ApiError } from "../../platform/errors";

export async function checkPassword(account: Account, password: string) {
  const stored = await User.findById(account._id).select("+passwordHash");
  if (!stored || !(await argon2.verify(stored.passwordHash, password)))
    throw new ApiError(401, "INVALID_CREDENTIALS");
}
export function authenticator(account: Account, cipher?: string) {
  return new TOTP({
    issuer: "Ecom",
    label: account.email,
    secret: cipher ? Secret.fromBase32(open(cipher)) : new Secret({ size: 20 }),
  });
}
export function checkCode(
  account: Account,
  code: string | undefined,
  cipher = account.totpCipher,
) {
  if (!cipher || !code) throw new ApiError(401, "INVALID_CODE");
  const timestamp = Date.now();
  const offset = authenticator(account, cipher).validate({
    token: code,
    window: 1,
    timestamp,
  });
  if (offset === null) throw new ApiError(401, "INVALID_CODE");
  const step = Math.floor(timestamp / 30000) + offset;
  if (step <= (account.lastTotpStep ?? -1))
    throw new ApiError(401, "INVALID_CODE");
  account.lastTotpStep = step;
}
export function profile(account: Account) {
  const { id, email, name, verifiedAt, status, roles, createdAt } = account;
  return {
    id,
    email,
    name,
    verifiedAt,
    status,
    roles,
    createdAt,
    twoFactorEnabled: !!account.totpCipher,
  };
}
