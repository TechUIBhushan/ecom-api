import { z } from "zod";
export const config = z
  .object({
    MONGO_URI: z
      .string()
      .startsWith("mongodb")
      .refine(
        (uri) => !!new URLSearchParams(uri.split("?")[1]).get("replicaSet"),
        "replicaSet required",
      ),
    REDIS_URL: z.url(),
    SMTP_URL: z.url(),
    MAIL_FROM: z.email(),
    PORT: z.coerce.number().int().positive().default(3000),
    JWT_SECRET: z.string().regex(/^[a-f0-9]{64}$/),
    DATA_KEY: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine((env) => env.DATA_KEY !== env.JWT_SECRET, "Use independent keys")
  .parse(process.env);
