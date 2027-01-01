import { verifySignature } from "../adapters/signature";
import express, { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import {
  authenticate,
  authorize,
  PermissionCode,
} from "../modules/access/policy";
import { authorizeStore, StoreAccess } from "../modules/stores/policy";
import { runOnce } from "./idempotency";
import { ApiError } from "./errors";
import { Audit } from "./models";
import { redis } from "./database";
import { throttleId } from "./secrets";

export const router = express.Router();
export const timestamps = {
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};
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
type Context = {
  req: Request;
  res: Response;
  resourceId?: string;
  transaction?: mongoose.ClientSession;
};
type Access = "public" | "self" | PermissionCode | StoreAccess;
type StoreContext = { store: Awaited<ReturnType<typeof authorizeStore>> };
function isStoreAccess(access: Access): access is StoreAccess {
  return access.startsWith("store.");
}
type Result = {
  afterCommit?: (res: Response) => void;
  status: number;
  data?: unknown;
  failure?: ApiError;
};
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
    context: Context &
      (A extends "public" ? object : Identity) &
      (A extends StoreAccess ? StoreContext : object),
  ) => Promise<Result>,
  keyed = false,
  success?: z.ZodType,
) {
  const channel = path.startsWith("/webhooks/")
    ? path.split("/")[2]
    : undefined;
  const specPath = path.replace(/:(\w+)/g, "{$1}");
  const input = z.toJSONSchema(schema, { io: "input" });
  const parameters: unknown[] = Array.from(
    path.matchAll(/:(\w+)/g),
    (match) => ({
      in: "path",
      name: match[1],
      required: true,
      schema:
        match[1] === "provider"
          ? { type: "string", enum: ["local"] }
          : z.toJSONSchema(id),
    }),
  );
  if (channel)
    for (const name of ["X-Provider-Timestamp", "X-Provider-Signature"])
      parameters.push({
        in: "header",
        name,
        required: true,
        schema: { type: "string" },
      });
  if (keyed)
    parameters.push({
      in: "header",
      name: "Idempotency-Key",
      required: true,
      schema: { type: "string", minLength: 1, maxLength: 128 },
    });
  if (method === "get")
    for (const [name, property] of Object.entries(input.properties ?? {}))
      parameters.push({
        name,
        in: "query",
        required: input.required?.includes(name) ?? false,
        schema: property,
      });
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
      ...(success
        ? {
            "200": {
              description: "Success",
              content: {
                "application/json": {
                  schema: z.toJSONSchema(
                    z.object({
                      data: success,
                      meta: z.object({
                        requestId: z.uuid(),
                        nextCursor: z.string().nullable().optional(),
                      }),
                    }),
                  ),
                },
              },
            },
          }
        : {
            "2XX": {
              description: "Success, data and request metadata or empty 204",
            },
          }),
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
    if (channel) verifySignature(req, channel, res.locals.rawBody);
    else if (
      Object.values(req.params).some((value) => !id.safeParse(value).success)
    )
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
    const execute = async (transaction?: mongoose.ClientSession) => {
      const identity =
        access === "public"
          ? undefined
          : await authenticate(req.get("authorization"), write);
      let store;
      if (identity && isStoreAccess(access)) {
        const storeId = req.params.storeId;
        if (typeof storeId !== "string")
          throw new ApiError(400, "STORE_ID_REQUIRED");
        store = await authorizeStore(identity.account, storeId, access, write);
      } else if (
        identity &&
        access !== "self" &&
        access !== "public" &&
        !isStoreAccess(access)
      )
        await authorize(identity.account, access);
      const context = {
        req,
        res,
        resourceId,
        transaction,
        store,
        ...identity,
      } as Parameters<typeof handler>[1];
      const result =
        keyed && identity
          ? await runOnce(
              identity.account._id,
              method + " " + path,
              req.get("Idempotency-Key"),
              [req.params, data],
              () => handler(data, context),
            )
          : await handler(data, context);
      if (write)
        await Audit.create({
          actor: identity?.account._id,
          store: store?._id,
          action: method + " " + path,
          resourceId: String(
            Object.values(req.params).at(-1) ??
              identity?.account.id ??
              "public",
          ),
          requestId: res.locals.requestId,
        });
      return result;
    };
    let result: Result;
    try {
      result = write
        ? await mongoose.connection.transaction(execute)
        : await execute();
    } catch (error) {
      // Concurrent first deliveries can race the unique event insert.
      if (
        !channel ||
        !(error instanceof mongoose.mongo.MongoServerError) ||
        error.code !== 11000 ||
        !error.keyPattern?.eventId
      )
        throw error;
      result = await mongoose.connection.transaction(execute);
    }
    // Replayed refresh tokens must commit revocation before returning 401.
    if (result.failure) throw result.failure;
    result.afterCommit?.(res);
    reply(res, result.status, result.data);
  });
}

export const address = {
  recipient: field(),
  phone: field(24),
  line1: field(200),
  line2: z.string().trim().max(200).optional(),
  city: field(),
  region: field(),
  postalCode: field(16),
  country: z.string().regex(/^[A-Z]{2}$/),
};
