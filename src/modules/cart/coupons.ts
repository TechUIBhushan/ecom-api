import { z } from "zod";
import { ApiError } from "../../platform/errors";
import { route, pagination, partial, field, empty } from "../../platform/http";
import { page, view } from "../../platform/page";
import { Coupon } from "./models";

const base = "/stores/:storeId/coupons";
const fields = {
  code: field(40),
  discountBps: z.int().min(1).max(10000),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
};
async function save(coupon: InstanceType<typeof Coupon>) {
  if (coupon.startsAt >= coupon.endsAt)
    throw new ApiError(422, "INVALID_DATE_RANGE");
  await coupon.save();
  return view(coupon.toObject());
}
route(
  "get",
  base,
  "store.manager",
  z.strictObject({ ...pagination, code: fields.code.optional() }),
  async (input, { store, res }) => {
    const rows = await page(
      input,
      res,
      "coupons:" + store.id,
      (where, sort, limit) =>
        Coupon.find({
          ...where,
          store: store._id,
          deletedAt: null,
          ...(input.code && { code: input.code.toUpperCase() }),
        })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);
route(
  "post",
  base,
  "store.manager",
  z.strictObject(fields),
  async (input, { store }) => ({
    status: 201,
    data: await save(new Coupon({ ...input, store: store._id })),
  }),
);
route(
  "patch",
  base + "/:id",
  "store.manager",
  partial(fields),
  async (input, { store, resourceId }) => {
    const coupon = await Coupon.findOne({
      _id: resourceId,
      store: store._id,
      deletedAt: null,
    });
    if (!coupon) throw new ApiError(404, "COUPON_NOT_FOUND");
    coupon.set(input);
    return { status: 200, data: await save(coupon) };
  },
);
route(
  "delete",
  base + "/:id",
  "store.manager",
  empty,
  async (_, { store, resourceId }) => {
    const result = await Coupon.updateOne(
      { _id: resourceId, store: store._id, deletedAt: null },
      { deletedAt: new Date() },
    );
    if (!result.matchedCount) throw new ApiError(404, "COUPON_NOT_FOUND");
    return { status: 204 };
  },
);
