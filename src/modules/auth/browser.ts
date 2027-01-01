import { parse } from "cookie";
import { Request, Response } from "express";
import { randomToken } from "../../platform/secrets";
import { ApiError } from "../../platform/errors";

export const refreshCookie = "__Host-refresh";
export const csrfCookie = "__Host-xsrf";
export const csrfHeader = "X-XSRF-TOKEN";
const options = { secure: true, sameSite: "strict", path: "/" } as const;

export function issueCookies(res: Response, refresh: string, expires: Date) {
  res.cookie(refreshCookie, refresh, { ...options, expires, httpOnly: true });
  res.cookie(csrfCookie, randomToken(), { ...options, expires });
}
export function clearCookies(res: Response) {
  res.clearCookie(refreshCookie, { ...options, httpOnly: true });
  res.clearCookie(csrfCookie, options);
}
export function readRefresh(req: Request) {
  const cookies = parse(req.headers.cookie ?? "");
  const csrf = cookies[csrfCookie];
  if (!csrf || !/^[a-f0-9]{64}$/.test(csrf) || req.get(csrfHeader) !== csrf)
    throw new ApiError(403, "INVALID_CSRF");
  const refresh = cookies[refreshCookie];
  if (!refresh || !/^[a-f0-9]{64}$/.test(refresh))
    throw new ApiError(401, "INVALID_REFRESH");
  return refresh;
}
