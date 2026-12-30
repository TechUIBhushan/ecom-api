import { model, Schema, Types } from "mongoose";

const options = {
  timestamps: true,
  strict: "throw",
  optimisticConcurrency: true,
} as const;
const user = {
  type: Schema.Types.ObjectId,
  ref: "User",
  required: true,
} as const;
const date = { type: Date, required: true } as const;
const text = (maxlength = 120) =>
  ({ type: String, required: true, trim: true, maxlength }) as const;
const secret = { type: String, select: false } as const;
const removed = { deletedAt: { type: Date, default: null } };
const refs = (ref: string, max: number) => ({
  type: [{ type: Schema.Types.ObjectId, ref }],
  validate: (ids: Types.ObjectId[]) =>
    ids.length <= max && new Set(ids.map(String)).size === ids.length,
});

export const Permission = model(
  "Permission",
  new Schema(
    { code: { ...text(), unique: true }, description: text(300) },
    options,
  ),
);
const roleSchema = new Schema(
  { name: text(), permissions: refs("Permission", 100), ...removed },
  options,
);
roleSchema.index(
  { name: 1 },
  { unique: true, partialFilterExpression: { deletedAt: null } },
);
export const Role = model("Role", roleSchema);
const userSchema = new Schema(
  {
    email: {
      ...text(254),
      lowercase: true,
      unique: true,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    name: text(),
    passwordHash: { ...secret, required: true },
    roles: refs("Role", 10),
    verifiedAt: Date,
    status: {
      type: String,
      enum: ["ACTIVE", "SUSPENDED"],
      default: "ACTIVE",
      required: true,
    },
    totpCipher: secret,
    pendingTotpCipher: secret,
    pendingUntil: Date,
    lastTotpStep: Number,
    authVersion: { type: Number, default: 0 },
    ...removed,
  },
  options,
);
userSchema.index({ status: 1, createdAt: -1 });
export const User = model("User", userSchema);
export type Account = InstanceType<typeof User>;
export const active = { status: "ACTIVE", deletedAt: null } as const;

const sessionSchema = new Schema(
  {
    user,
    device: text(256),
    expiresAt: date,
    revokedAt: Date,
    lastUsedAt: date,
  },
  options,
);
sessionSchema.index({ user: 1, revokedAt: 1, expiresAt: 1 });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const Session = model("Session", sessionSchema);
const tokenSchema = new Schema(
  {
    user,
    session: { type: Schema.Types.ObjectId, ref: "Session" },
    purpose: {
      type: String,
      required: true,
      enum: ["VERIFY", "RESET", "REFRESH", "LOGIN_2FA"],
    },
    digest: { ...secret, required: true, unique: true },
    expiresAt: date,
    usedAt: Date,
  },
  options,
);
tokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
tokenSchema.index({ user: 1, purpose: 1 });
export const Token = model("Token", tokenSchema);
const addressSchema = new Schema(
  {
    user,
    recipient: text(),
    phone: text(24),
    line1: text(200),
    line2: { type: String, maxlength: 200 },
    city: text(),
    region: text(),
    postalCode: text(16),
    country: { ...text(2), match: /^[A-Z]{2}$/ },
    ...removed,
  },
  options,
);
addressSchema.index({ user: 1, deletedAt: 1 });
export const Address = model("Address", addressSchema);

const auditSchema = new Schema(
  {
    actor: { type: Schema.Types.ObjectId, ref: "User" },
    action: text(),
    resourceId: text(),
    requestId: text(),
  },
  options,
);
auditSchema.index({ actor: 1, createdAt: -1 });
export const Audit = model("Audit", auditSchema);
const mailSchema = new Schema(
  {
    payloadCipher: { ...secret, required: true },
    attempts: { type: Number, default: 0 },
    dueAt: date,
    lease: String,
  },
  options,
);
mailSchema.index({ dueAt: 1 });
export const Mail = model("Mail", mailSchema);
