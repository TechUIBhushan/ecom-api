import { timestamps } from "../../platform/http";
import { z } from "zod";
import { route, field, empty, partial, pagination } from "../../platform/http";
import { page, view } from "../../platform/page";
import { ApiError, requireValue } from "../../platform/errors";
import { slugPattern } from "../stores/models";
import { Category, Brand, Product } from "./models";

const slug = field().regex(slugPattern);
const fields = { name: field(), slug };
function register(
  base: string,
  model: typeof Category,
  key: "category" | "brand",
) {
  route(
    "get",
    base,
    "public",
    z.strictObject({ ...pagination, slug: slug.optional() }),
    async (query, { res }) => {
      const rows = await page(query, res, base, (where, sort, limit) =>
        model
          .find({
            ...where,
            deletedAt: null,
            ...(query.slug && { slug: query.slug }),
          })
          .sort(sort)
          .limit(limit)
          .lean(),
      );
      return { status: 200, data: rows.map(view) };
    },
    false,
    z.array(
      z.object({
        ...timestamps,
        id: z.string(),
        name: z.string(),
        slug: z.string(),
      }),
    ),
  );
  route("get", base + "/:id", "public", empty, async (_, { resourceId }) => {
    const doc = await model
      .findOne({ _id: resourceId, deletedAt: null })
      .lean();
    return { status: 200, data: view(requireValue(doc)) };
  });
  route(
    "post",
    base,
    "catalog.write",
    z.strictObject(fields),
    async (input) => {
      const doc = await model.create(input);
      return { status: 201, data: view(doc.toObject()) };
    },
  );
  route(
    "patch",
    base + "/:id",
    "catalog.write",
    partial(fields),
    async (input, { resourceId }) => {
      const doc = await model
        .findOneAndUpdate(
          { _id: resourceId, deletedAt: null },
          { $set: input },
          { returnDocument: "after" },
        )
        .lean();
      return { status: 200, data: view(requireValue(doc)) };
    },
  );
  route(
    "delete",
    base + "/:id",
    "catalog.write",
    empty,
    async (_, { resourceId }) => {
      requireValue(
        await model.findOneAndUpdate(
          { _id: resourceId, deletedAt: null },
          { deletedAt: new Date() },
        ),
      );
      if (await Product.exists({ [key]: resourceId, deletedAt: null }))
        throw new ApiError(409, "TAXONOMY_IN_USE");
      return { status: 204 };
    },
  );
}
register("/categories", Category, "category");
register("/brands", Brand, "brand");

// Acquire a write conflict with concurrent taxonomy retirement.
export async function checkReferences(input: {
  categoryId?: string;
  brandId?: string;
}) {
  for (const [model, id] of [
    [Category, input.categoryId],
    [Brand, input.brandId],
  ] as const) {
    if (!id) continue;
    const result = await model.updateOne(
      { _id: id, deletedAt: null },
      { $inc: { __v: 1 } },
      { timestamps: false },
    );
    if (!result.matchedCount) throw new ApiError(422, "INVALID_TAXONOMY");
  }
}
