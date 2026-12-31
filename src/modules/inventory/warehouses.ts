import { z } from "zod";
import {
  address,
  field,
  empty,
  route,
  partial,
  pagination,
} from "../../platform/http";
import { ApiError, requireValue } from "../../platform/errors";
import { page, view } from "../../platform/page";
import {
  hasOpenOrders,
  hasReturnableStock,
  hasStock,
} from "../stores/commerce";
import { Warehouse, Balance } from "./models";

const base = "/stores/:storeId/warehouses";
const fields = { name: field(), ...address };
route(
  "get",
  base,
  "store.staff",
  z.strictObject(pagination),
  async (input, { store, res }) => {
    const rows = await page(
      input,
      res,
      "warehouses:" + store.id,
      (where, sort, limit) =>
        Warehouse.find({ ...where, store: store._id, deletedAt: null })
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
  async (input, { store }) => {
    const warehouse = await Warehouse.create({ ...input, store: store._id });
    return { status: 201, data: view(warehouse.toObject()) };
  },
);
route(
  "patch",
  base + "/:id",
  "store.manager",
  partial(fields),
  async (input, { store, resourceId }) => {
    const warehouse = await Warehouse.findOneAndUpdate(
      { _id: resourceId, store: store._id, deletedAt: null },
      { $set: input },
      { returnDocument: "after" },
    ).lean();
    return {
      status: 200,
      data: view(requireValue(warehouse, 404, "WAREHOUSE_NOT_FOUND")),
    };
  },
);
route(
  "delete",
  base + "/:id",
  "store.manager",
  empty,
  async (_, { store, resourceId }) => {
    const deletedAt = new Date();
    const warehouse = await Warehouse.findOneAndUpdate(
      { _id: resourceId, store: store._id, deletedAt: null },
      { deletedAt },
    );
    if (!warehouse) throw new ApiError(404, "WAREHOUSE_NOT_FOUND");
    if (
      (await hasStock(store._id, undefined, warehouse._id)) ||
      (await hasOpenOrders(store._id, warehouse._id)) ||
      (await hasReturnableStock(store._id, { warehouse: warehouse._id }))
    )
      throw new ApiError(409, "WAREHOUSE_IN_USE");
    await Balance.updateMany(
      { store: store._id, warehouse: warehouse._id, deletedAt: null },
      { deletedAt },
    );
    return { status: 204 };
  },
);
