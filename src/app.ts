import { describeCheckout } from "./modules/orders/contract";
import { describeAuth, browserSecurity } from "./modules/auth/contract";
import express, { ErrorRequestHandler } from "express";
import cors from "cors";
import { config } from "./platform/config";
import helmet from "helmet";
import swagger from "swagger-ui-express";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { ZodError } from "zod";
import { router, paths, id } from "./platform/http";
import { authenticate } from "./modules/access/policy";
import { authorizeStore } from "./modules/stores/policy";
import { ApiError } from "./platform/errors";
import { redis } from "./platform/database";
import "./modules/auth/routes";
import "./modules/users/routes";
import "./modules/access/routes";
import "./modules/stores/routes";
import "./modules/catalog/routes";
import "./modules/reviews/routes";
import "./modules/inventory/warehouses";
import "./modules/inventory/routes";
import "./modules/cart/routes";
import "./modules/cart/wishlist";
import "./modules/cart/coupons";
import "./modules/orders/checkout";
import "./modules/orders/routes";
import "./modules/orders/shipping";
import "./modules/payments/routes";
import "./modules/payments/webhooks";
import "./modules/returns/routes";
import "./modules/notifications/routes";
import "./modules/admin/routes";
import { describeAccount } from "./modules/users/contract";
import { describePanel } from "./modules/stores/contract";
import "./modules/admin/system";

export const app = express();
app.use(helmet());
if (config.WEB_ORIGIN) {
  const allowed = config.WEB_ORIGIN;
  app.use(
    "/api/v1",
    cors({
      origin: (origin, callback) => callback(null, origin === allowed),
      credentials: true,
      exposedHeaders: ["X-Request-Id"],
    }),
  );
}
app.use(
  "/api/v1/media",
  express.static("media", {
    setHeaders(res) {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    },
  }),
);
app.use((_req, res, next) => {
  res.locals.requestId = randomUUID();
  res.set("X-Request-Id", res.locals.requestId);
  res.set("Cache-Control", "no-store");
  next();
});
app.post(
  "/api/v1/stores/:storeId/products/:id/images/upload",
  async (req, _res, next) => {
    // The transactional write rechecks access in case membership changes during upload.
    const { account } = await authenticate(req.get("authorization"), false);
    if (!id.safeParse(req.params.storeId).success)
      throw new ApiError(400, "INVALID_ID");
    const store = await authorizeStore(
      account,
      req.params.storeId,
      "store.manager",
      false,
    );
    if (store.status === "SUSPENDED")
      throw new ApiError(403, "STORE_SUSPENDED");
    next();
  },
  express.json({ limit: "2800kb" }),
);
app.use(
  express.json({
    limit: "32kb",
    verify(req, res, body) {
      if (req.url?.toLowerCase().startsWith("/api/v1/webhooks/"))
        (res as express.Response).locals.rawBody = body;
    },
  }),
);
app.use((req, _res, next) => {
  if (
    (req.headers["transfer-encoding"] ||
      Number(req.headers["content-length"]) > 0) &&
    !req.is("application/json")
  )
    throw new ApiError(415, "JSON_REQUIRED");
  next();
});
describeAuth();
describeCheckout();
describeAccount();
describePanel();
const spec = {
  openapi: "3.1.0",
  info: {
    title: "Ecom API",
    version: "1.0.0",
  },
  servers: [{ url: "/api/v1" }],
  paths,
  components: {
    securitySchemes: {
      ...browserSecurity,
      bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
  },
};
app.get("/openapi.json", (_req, res) => res.json(spec));
app.use("/docs", swagger.serve, swagger.setup(spec));
app.use("/api/v1", router);
app.use(() => {
  throw new ApiError(404, "NOT_FOUND");
});
const errors: ErrorRequestHandler = (error, req, res, _next) => {
  let failure = new ApiError(500, "INTERNAL_ERROR");
  if (error instanceof ApiError) failure = error;
  else if (error instanceof ZodError)
    failure = new ApiError(req.method === "GET" ? 400 : 422, "INVALID_INPUT");
  else if (error instanceof mongoose.Error.ValidationError)
    failure = new ApiError(422, "INVALID_INPUT");
  else if (error.code === 11000 || error instanceof mongoose.Error.VersionError)
    failure = new ApiError(409, "CONFLICT");
  else if (error.status === 413) failure = new ApiError(413, "BODY_TOO_LARGE");
  else if (error.status === 415)
    failure = new ApiError(415, "UNSUPPORTED_MEDIA");
  else if (error.status === 400) failure = new ApiError(400, "INVALID_JSON");
  else if (!redis.isReady || mongoose.connection.readyState !== 1)
    failure = new ApiError(503, "UNAVAILABLE");
  else console.error("Unhandled error", res.locals.requestId, error.name);
  const fields =
    error instanceof ZodError
      ? error.issues.map((issue) => issue.path.join("."))
      : failure.fields;
  res.status(failure.status).json({
    error: { code: failure.code, message: failure.message, fields },
    meta: { requestId: res.locals.requestId },
  });
};
app.use(errors);
