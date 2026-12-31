import { model, Schema, Types } from "mongoose";
import { options, text, user, secret } from "./schema";
import { User } from "./models";
import { ApiError } from "./errors";
import { digest, seal, open } from "./secrets";

const schema = new Schema(
  {
    actor: user,
    operation: text(),
    key: text(128),
    digest: text(),
    resultCipher: { ...secret, required: true },
  },
  options,
);
schema.index({ actor: 1, operation: 1, key: 1 }, { unique: true });
const Idempotency = model("Idempotency", schema);

export async function runOnce<T>(
  actor: Types.ObjectId,
  operation: string,
  key: string | undefined,
  input: unknown,
  execute: () => Promise<T>,
): Promise<T> {
  if (!key?.trim() || key.length > 128)
    throw new ApiError(400, "INVALID_IDEMPOTENCY_KEY");
  // A contending transaction retries from a fresh snapshot before looking up the winner.
  await User.updateOne(
    { _id: actor },
    { $inc: { __v: 1 } },
    { timestamps: false },
  );
  const scope = { actor, operation, key: key.trim() };
  const hash = digest(JSON.stringify(input));
  const previous = await Idempotency.findOne(scope).select("+resultCipher");
  if (previous) {
    if (previous.digest !== hash)
      throw new ApiError(409, "IDEMPOTENCY_CONFLICT");
    return JSON.parse(open(previous.resultCipher));
  }
  const result = await execute();
  await Idempotency.create({
    ...scope,
    digest: hash,
    resultCipher: seal(JSON.stringify(result)),
  });
  return result;
}
