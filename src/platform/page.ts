import { Response } from "express";
import { createHmac } from "node:crypto";
import { Types } from "mongoose";
import { config } from "./config";
import { ApiError } from "./errors";
type Item = { _id: Types.ObjectId; createdAt: Date; name?: string };
type Options = {
  limit: number;
  sort: "createdAt" | "-createdAt" | "name" | "-name";
  cursor?: string;
};
export async function page<T extends Item>(
  options: Options,
  res: Response,
  scope: string,
  read: (
    where: object,
    sort: Record<string, 1 | -1>,
    limit: number,
  ) => PromiseLike<T[]>,
) {
  const { limit, cursor, ...filters } = options;
  const direction = options.sort.startsWith("-") ? -1 : 1;
  const key = options.sort.endsWith("name") ? "name" : "createdAt";
  const op = direction === 1 ? "$gt" : "$lt";
  const sign = (position: string) =>
    createHmac("sha256", config.DATA_KEY)
      .update(JSON.stringify([scope, filters, position]))
      .digest("base64url");
  let where = {};
  if (cursor) {
    const [value, id, signature, extra] = cursor.split(".");
    if (
      extra !== undefined ||
      !value ||
      (key === "createdAt" && !/^\d{13}$/.test(value)) ||
      !Types.ObjectId.isValid(id) ||
      signature !== sign(value + "." + id)
    )
      throw new ApiError(400, "INVALID_CURSOR");
    const positionValue =
      key === "createdAt"
        ? new Date(Number(value))
        : Buffer.from(value, "base64url").toString("utf8");
    where = {
      $or: [
        { [key]: { [op]: positionValue } },
        { [key]: positionValue, _id: { [op]: new Types.ObjectId(id) } },
      ],
    };
  }
  const rows = await read(
    where,
    { [key]: direction, _id: direction },
    limit + 1,
  );
  res.locals.nextCursor = null;
  if (rows.length > limit) {
    rows.pop();
    const last = rows[limit - 1];
    const value =
      key === "createdAt"
        ? last.createdAt.getTime()
        : Buffer.from(last.name!).toString("base64url");
    const position = value + "." + last._id;
    res.locals.nextCursor = position + "." + sign(position);
  }
  return rows;
}
export function view<T extends Item>(record: T) {
  const { _id, __v, deletedAt, ...values } = record as T & {
    __v?: number;
    deletedAt?: Date | null;
  };
  return { id: _id, ...values };
}
