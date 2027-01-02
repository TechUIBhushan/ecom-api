import { z } from "zod";
import { Types } from "mongoose";
import { id, field, pagination, route } from "../../platform/http";
import { page, view } from "../../platform/page";
import { Balance, Movement, kinds, lowStock } from "./models";
import { Warehouse } from "./models";
import { Variant } from "../catalog/models";
import {
  adjust,
  transfer,
  checkVariant,
  checkWarehouse,
  ensureBalance,
} from "./stock";

const base = "/stores/:storeId/inventory";
const filters = { ...pagination, warehouseId: id.optional() };
const objectId = (value: string) => new Types.ObjectId(value);
const stockInput = { warehouseId: id, variantId: id };

route(
  "post",
  base + "/adjustments",
  "store.manager",
  z.strictObject({
    ...stockInput,
    delta: z.int().refine((value) => value !== 0),
    reason: field(300),
    source: z.enum(["available", "inspection"]).default("available"),
  }),
  async (input, { store, account }) => {
    const key = {
      store: store._id,
      variant: objectId(input.variantId),
      warehouse: objectId(input.warehouseId),
    };
    return {
      status: 201,
      data: await adjust(
        key,
        account._id,
        input.delta,
        input.reason,
        input.source,
      ),
    };
  },
);

route(
  "post",
  base + "/transfers",
  "store.manager",
  z
    .strictObject({
      variantId: id,
      fromWarehouseId: id,
      toWarehouseId: id,
      quantity: z.int().positive(),
    })
    .refine(
      (input) =>
        input.fromWarehouseId.toLowerCase() !==
        input.toWarehouseId.toLowerCase(),
    ),
  async (input, { store, account }) => {
    const from = {
      store: store._id,
      variant: objectId(input.variantId),
      warehouse: objectId(input.fromWarehouseId),
    };
    return {
      status: 201,
      data: await transfer(
        from,
        objectId(input.toWarehouseId),
        account._id,
        input.quantity,
      ),
    };
  },
);

route(
  "get",
  base + "/movements",
  "store.staff",
  z.strictObject({
    ...filters,
    variantId: id.optional(),
    kind: z.enum(kinds).optional(),
  }),
  async (input, { store, res }) => {
    const rows = await page(
      input,
      res,
      "movements:" + store.id,
      (where, sort, limit) =>
        Movement.find({
          ...where,
          store: store._id,
          ...(input.variantId && { variant: input.variantId }),
          ...(input.warehouseId && { warehouse: input.warehouseId }),
          ...(input.kind && { kind: input.kind }),
        })
          .sort(sort)
          .limit(limit)
          .lean(),
    );
    return { status: 200, data: rows.map(view) };
  },
);

for (const suffix of ["", "/low-stock", "/:variantId"]) {
  route(
    "get",
    base + suffix,
    "store.staff",
    z.strictObject(filters),
    async (input, { store, req, res }) => {
      const warehouse = input.warehouseId && objectId(input.warehouseId);
      const variant =
        req.params.variantId && objectId(String(req.params.variantId));
      if (warehouse) await checkWarehouse(store._id, warehouse);
      if (variant) await checkVariant(store._id, variant);
      const rows = await page(input, res, req.path, (where, sort, limit) =>
        Balance.find({
          ...where,
          store: store._id,
          deletedAt: null,
          ...(warehouse && { warehouse }),
          ...(variant && { variant }),
          ...(suffix === "/low-stock" && lowStock),
        })
          .sort(sort)
          .limit(limit)
          .lean(),
      );
      const variants = await Variant.find({
        store: store._id,
        _id: { $in: rows.map((row) => row.variant) },
      })
        .select("sku label")
        .lean();
      const warehouses = await Warehouse.find({
        store: store._id,
        _id: { $in: rows.map((row) => row.warehouse) },
      })
        .select("name")
        .lean();
      const names = new Map(
        warehouses.map((row) => [String(row._id), row.name]),
      );
      const labels = new Map(
        variants.map((row) => [String(row._id), row.sku + " · " + row.label]),
      );
      return {
        status: 200,
        data: rows.map((row) => ({
          ...view(row),
          warehouseName: names.get(String(row.warehouse)),
          variantName: labels.get(String(row.variant)),
        })),
      };
    },
  );
}
route(
  "patch",
  base + "/:variantId",
  "store.manager",
  z.strictObject({ warehouseId: id, threshold: z.int().nonnegative() }),
  async (input, { store, req }) => {
    const row = await ensureBalance(
      {
        store: store._id,
        variant: objectId(String(req.params.variantId)),
        warehouse: objectId(input.warehouseId),
      },
      input.threshold,
    );
    return { status: 200, data: view(row) };
  },
);
