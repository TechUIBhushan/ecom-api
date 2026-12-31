import { z } from "zod";
import { empty, pagination, route } from "../../platform/http";
import { ApiError } from "../../platform/errors";
import { page, view } from "../../platform/page";
import { Notification } from "../orders/models";

route(
  "get",
  "/notifications",
  "self",
  z.strictObject({
    ...pagination,
    unread: z.enum(["true", "false"]).optional(),
  }),
  async (input, { account, res }) => {
    const rows = await page(
      input,
      res,
      "notifications:" + account.id,
      (where, sort, limit) =>
        Notification.find({
          ...where,
          user: account._id,
          ...(input.unread !== undefined && {
            readAt: input.unread === "true" ? null : { $ne: null },
          }),
        })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);
route(
  "patch",
  "/notifications/:id/read",
  "self",
  empty,
  async (_, { account, resourceId }) => {
    const row = await Notification.findOne({
      _id: resourceId,
      user: account._id,
    });
    if (!row) throw new ApiError(404, "NOTIFICATION_NOT_FOUND");
    if (!row.readAt) {
      row.readAt = new Date();
      await row.save();
    }
    return { status: 200, data: view(row.toObject()) };
  },
);
route(
  "patch",
  "/notifications/read-all",
  "self",
  empty,
  async (_, { account }) => {
    const { modifiedCount } = await Notification.updateMany(
      { user: account._id, readAt: null },
      { readAt: new Date() },
    );
    return { status: 200, data: { modifiedCount } };
  },
);
