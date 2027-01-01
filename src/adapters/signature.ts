import { createHmac, timingSafeEqual } from "node:crypto";
import { Request } from "express";
import { config } from "../platform/config";
import { ApiError } from "../platform/errors";

export function localEnabled() {
  return !!config.LOCAL_PROVIDER_KEY && process.env.NODE_ENV !== "production";
}
export function localKey() {
  if (!config.LOCAL_PROVIDER_KEY || !localEnabled())
    throw new ApiError(503, "PROVIDER_DISABLED");
  return Buffer.from(config.LOCAL_PROVIDER_KEY, "hex");
}
export function sign(channel: string, timestamp: string, body: Buffer) {
  return createHmac("sha256", localKey())
    .update(channel + ".local." + timestamp + ".")
    .update(body)
    .digest();
}
export function verifySignature(req: Request, channel: string, body?: Buffer) {
  if (req.params.provider !== "local")
    throw new ApiError(404, "UNKNOWN_PROVIDER");
  const timestamp = req.get("X-Provider-Timestamp") ?? "";
  const signature = req.get("X-Provider-Signature") ?? "";
  if (
    !body ||
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(
      Buffer.from(signature, "hex"),
      sign(channel, timestamp, body),
    )
  )
    throw new ApiError(401, "INVALID_SIGNATURE");
}
