import { z } from "zod";
import { paths } from "../../platform/http";
import { csrfHeader, refreshCookie } from "./browser";

const session = z.object({
  accessToken: z.string(),
  sessionId: z.string(),
  expiresAt: z.iso.datetime(),
  user: z.object({
    id: z.string(),
    name: z.string(),
    email: z.email(),
    roles: z.array(z.string()),
    permissions: z.array(z.string()),
  }),
});
const accepted = z.object({ accepted: z.literal(true) });
export const profile = z.object({
  id: z.string(),
  name: z.string(),
  email: z.email(),
  verifiedAt: z.iso.datetime().nullable().optional(),
  status: z.string(),
  roles: z.array(z.string()),
  createdAt: z.iso.datetime(),
  twoFactorEnabled: z.boolean(),
});

export const browserSecurity = {
  refresh: { type: "apiKey", in: "cookie", name: refreshCookie },
  xsrf: {
    type: "apiKey",
    in: "header",
    name: csrfHeader,
    description: "Copy the __Host-xsrf cookie into this header.",
  },
};

export function describeAuth() {
  const responses: Record<string, Record<number, z.ZodType | null>> = {
    register: { 201: profile },
    login: { 200: session, 202: z.object({ challengeToken: z.string() }) },
    "2fa/verify": {
      200: z.union([session, z.object({ enabled: z.literal(true) })]),
    },
    "refresh-token": { 200: session },
    logout: { 204: null },
    "logout-all": { 204: null },
    "verify-email": { 200: z.object({ verified: z.literal(true) }) },
    "resend-verification": { 202: accepted },
    "forgot-password": { 202: accepted },
    "reset-password": { 204: null },
  };
  for (const [name, statuses] of Object.entries(responses)) {
    const operation = paths["/auth/" + name].post as {
      responses: Record<string, unknown>;
      security: unknown;
    };
    delete operation.responses["2XX"];
    if (name === "refresh-token")
      operation.security = [{ refresh: [], xsrf: [] }];
    for (const [status, schema] of Object.entries(statuses)) {
      operation.responses[status] = schema
        ? {
            description: "Success",
            content: {
              "application/json": {
                schema: z.toJSONSchema(
                  z.object({
                    data: schema,
                    meta: z.object({ requestId: z.uuid() }),
                  }),
                ),
              },
            },
          }
        : { description: "No content" };
    }
  }
}
