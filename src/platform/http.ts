import express, { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import {
  authenticate,
  authorize,
  PermissionCode,
} from "../modules/access/policy";
import { ApiError } from "./errors";
import { Audit } from "./models";
import { redis } from "./database";
import { throttleId } from "./secrets";

export const router = express.Router();
export const paths: Record<string, Record<string, unknown>> = {};
export const id = z.string().regex(/^[0-9a-f]{24}$/i);
export const field = (length = 120) => z.string().trim().min(1).max(length);
export const empty = z.strictObject({});
export const pagination = {
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(256).optional(),
  sort: z.enum(["createdAt", "-createdAt"]).default("-createdAt"),
};
export function partial<T extends z.ZodRawShape>(fields: T) {
  return z
    .strictObject(fields)
    .partial()
    .refine((data) => Object.keys(data).length > 0);
}
export function reply(res: Response, status: number, data?: unknown) {
  if (status === 204) return res.status(204).end();
  return res.status(status).json({
    data,
    meta: {
      requestId: res.locals.requestId,
      nextCursor: res.locals.nextCursor,
    },
  });
}
type Identity = Awaited<ReturnType<typeof authenticate>>;
type Context = { req: Request; res: Response; resourceId?: string };
type Access = "public" | "self" | PermissionCode;
type Result = { status: number; data?: unknown; failure?: ApiError };
type Method = "get" | "post" | "patch" | "put" | "delete";

async function throttle(key: string, max: number) {
  if (!redis.isReady) throw new ApiError(503, "THROTTLE_UNAVAILABLE");
  const result = await redis
    .multi()
    .incr(key)
    .expire(key, 60, "NX")
    .exec()
    .catch(() => {
      throw new ApiError(503, "THROTTLE_UNAVAILABLE");
    });
  if (Number(result[0]) > max) throw new ApiError(429, "RATE_LIMIT");
}

export function route<T extends z.ZodType, A extends Access>(
  method: Method,
  path: string,
  access: A,
  schema: T,
  handler: (
    data: z.output<T>,
    context: Context & (A extends "public" ? object : Identity),
  ) => Promise<Result>,
) {
  const specPath = path.replace(/:(\w+)/g, "{$1}");
  const input = z.toJSONSchema(schema, { io: "input" });
  const parameters: unknown[] = Array.from(
    path.matchAll(/:(\w+)/g),
    (match) => ({
      in: "path",
      name: match[1],
      required: true,
      schema: z.toJSONSchema(id),
    }),
  );
  if (method === "get")
    for (const [name, property] of Object.entries(input.properties ?? {}))
      parameters.push({ name, in: "query", schema: property });
  const body = method !== "get" && !Object.is(schema, empty);
  paths[specPath] ??= {};
  paths[specPath][method] = {
    summary: method.toUpperCase() + " " + specPath + " (" + access + ")",
    parameters,
    security:
      path === "/auth/2fa/verify"
        ? [{ bearer: [] }, {}]
        : access === "public"
          ? []
          : [{ bearer: [] }],
    requestBody: body
      ? { required: true, content: { "application/json": { schema: input } } }
      : undefined,
    responses: {
      "2XX": { description: "Success, data and request metadata or empty 204" },
      default: { description: "Error code, message and request metadata" },
    },
  };
  router[method](path, async (req, res) => {
    const write = method !== "get";
    if (write && req.body !== undefined && !req.is("application/json"))
      throw new ApiError(415, "JSON_REQUIRED");
    if (write && Object.keys(req.query).length)
      throw new ApiError(400, "UNEXPECTED_QUERY");
    const resourceId = req.params.id as string | undefined;
    if (resourceId && !id.safeParse(resourceId).success)
      throw new ApiError(400, "INVALID_ID");
    const data = schema.parse(write ? (req.body ?? {}) : req.query);
    if (
      path.startsWith("/auth/") ||
      (path === "/users/me" && method === "delete")
    ) {
      if (path === "/auth/2fa/verify") {
        const proof = req.body?.challengeToken ?? req.get("authorization");
        if (proof) await throttle("auth:totp:" + throttleId(proof), 5);
      }
      await throttle("auth:ip:" + throttleId(String(req.ip)), 60);
      if (typeof data === "object" && data && "email" in data)
        await throttle(
          "auth:email:" + path + ":" + throttleId(String(data.email)),
          12,
        );
    }
    const execute = async () => {
      const identity =
        access === "public"
          ? undefined
          : await authenticate(req.get("authorization"), write);
      if (identity && access !== "self" && access !== "public")
        await authorize(identity.account, access);
      const context = { req, res, resourceId, ...identity } as Parameters<
        typeof handler
      >[1];
      const result = await handler(data, context);
      if (write)
        await Audit.create({
          actor: identity?.account._id,
          action: method + " " + path,
          resourceId: resourceId ?? identity?.account.id ?? "public",
          requestId: res.locals.requestId,
        });
      return result;
    };
    const result = write
      ? await mongoose.connection.transaction(execute)
      : await execute();
    // Replayed refresh tokens must commit revocation before returning 401.
    if (result.failure) throw result.failure;
    reply(res, result.status, result.data);
  });
}
