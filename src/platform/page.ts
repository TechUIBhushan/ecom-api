import { Response } from "express";
import { createHmac } from "node:crypto";
import { Types } from "mongoose";
import { config } from "./config";
import { ApiError } from "./errors";
type Item = { _id: Types.ObjectId; createdAt: Date };
type Options = {
  limit: number;
  sort: "createdAt" | "-createdAt";
  cursor?: string;
};
export async function page<T extends Item>(
  options: Options,
  res: Response,
  scope: string,
  read: (
    where: object,
    sort: { createdAt: 1 | -1; _id: 1 | -1 },
    limit: number,
  ) => PromiseLike<T[]>,
) {
  const { limit, cursor, ...filters } = options;
  const direction = options.sort === "createdAt" ? 1 : -1;
  const op = direction === 1 ? "$gt" : "$lt";
  const sign = (position: string) =>
    createHmac("sha256", config.DATA_KEY)
      .update(JSON.stringify([scope, filters, position]))
      .digest("base64url");
  let where = {};
  if (cursor) {
    const [time, id, signature, extra] = cursor.split(".");
    if (
      extra !== undefined ||
      !/^\d{13}$/.test(time) ||
      !Types.ObjectId.isValid(id) ||
      signature !== sign(time + "." + id)
    )
      throw new ApiError(400, "INVALID_CURSOR");
    const createdAt = new Date(Number(time));
    where = {
      $or: [
        { createdAt: { [op]: createdAt } },
        { createdAt, _id: { [op]: id } },
      ],
    };
  }
  const rows = await read(
    where,
    { createdAt: direction, _id: direction },
    limit + 1,
  );
  res.locals.nextCursor = null;
  if (rows.length > limit) {
    rows.pop();
    const last = rows[limit - 1];
    const position = last.createdAt.getTime() + "." + last._id;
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
