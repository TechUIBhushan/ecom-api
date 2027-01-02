import { timestamps } from "../../platform/http";
import { Balance } from "../inventory/models";
import { z } from "zod";
import { route, field, empty, partial, id } from "../../platform/http";
import { view } from "../../platform/page";
import { ApiError, requireValue } from "../../platform/errors";
import { hasReturnableStock, hasStock } from "../stores/commerce";
import { Product, Variant, ProductImage } from "./models";
import { Store } from "../stores/models";
import { router, paths } from "../../platform/http";
import sharp from "sharp";
import { checkReferences } from "./taxonomy";
import {
  filters,
  publicList,
  listProducts,
  productView,
  publishedProduct,
  withVariants,
} from "./list";
import { Types } from "mongoose";

const base = "/stores/:storeId/products";
const item = base + "/:id";
const variants = item + "/variants";
const images = item + "/images";
const productFields = {
  name: field(),
  description: field(4000),
  taxBps: z.int().min(0).max(10000),
  brandId: id,
  categoryId: id,
};
const variantFields = {
  sku: field(),
  label: field(),
  price: z.int().nonnegative(),
};
const imageFields = z.strictObject({
  url: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .startsWith("https://"),
  alt: field(200).optional(),
});

async function ownedProduct(store: Types.ObjectId, productId?: string) {
  const product = await Product.findOne({
    _id: productId,
    store,
    deletedAt: null,
  });
  if (!product) throw new ApiError(404, "PRODUCT_NOT_FOUND");
  return product;
}
export const productSchema = z.object({
  ...timestamps,
  id,
  store: id,
  brand: id,
  category: id,
  name: z.string(),
  description: z.string(),
  taxBps: z.int(),
  images: z.array(
    z.object({ id, url: z.string(), alt: z.string().optional() }),
  ),
  variants: z.array(
    z.object({
      id,
      sku: z.string(),
      ...timestamps,
      product: id,
      store: id,
      label: z.string(),
      price: z.int(),
      inStock: z.boolean(),
    }),
  ),
});
route(
  "get",
  "/products",
  "public",
  publicList,
  async (query, { res }) => listProducts(query, res),
  false,
  z.array(productSchema),
);
route(
  "get",
  "/products/:id",
  "public",
  empty,
  async (_, { resourceId }) => {
    const product = await publishedProduct(resourceId);
    const [detail] = await withVariants([product.toObject()]);
    return { status: 200, data: detail };
  },
  false,
  productSchema,
);
route(
  "get",
  base,
  "store.staff",
  z.strictObject(filters),
  async (query, { store, res }) => listProducts(query, res, store._id),
);
route(
  "post",
  base,
  "store.manager",
  z.strictObject(productFields),
  async (input, { store }) => {
    await checkReferences(input);
    const { categoryId, brandId, ...details } = input;
    const product = await Product.create({
      ...details,
      category: categoryId,
      brand: brandId,
      store: store._id,
    });
    return { status: 201, data: productView(product.toObject()) };
  },
);
route(
  "patch",
  item,
  "store.manager",
  partial(productFields),
  async (input, { store, resourceId }) => {
    const product = await ownedProduct(store._id, resourceId);
    await checkReferences(input);
    const { categoryId, brandId, ...details } = input;
    product.set(details);
    if (categoryId) product.category = new Types.ObjectId(categoryId);
    if (brandId) product.brand = new Types.ObjectId(brandId);
    await product.save();
    return { status: 200, data: productView(product.toObject()) };
  },
);
route(
  "delete",
  item,
  "store.manager",
  empty,
  async (_, { store, resourceId }) => {
    const product = await ownedProduct(store._id, resourceId);
    const filter = { product: product._id, store: store._id, deletedAt: null };
    const ids = (await Variant.find(filter).select("_id").lean()).map(
      (row) => row._id,
    );
    if (
      ids.length &&
      ((await hasStock(store._id, ids)) ||
        (await hasReturnableStock(store._id, { variant: { $in: ids } })))
    )
      throw new ApiError(409, "STOCK_EXISTS");
    product.deletedAt = new Date();
    await product.save();
    await Balance.updateMany(
      { store: store._id, variant: { $in: ids }, deletedAt: null },
      { deletedAt: product.deletedAt },
    );
    await Variant.updateMany(filter, { deletedAt: product.deletedAt });
    await ProductImage.deleteMany({ product: product._id });
    return { status: 204 };
  },
);
route(
  "post",
  variants,
  "store.manager",
  z.strictObject(variantFields),
  async (input, { store, resourceId }) => {
    const product = await ownedProduct(store._id, resourceId);
    const doc = await Variant.create({
      ...input,
      store: store._id,
      product: product._id,
    });
    return { status: 201, data: view(doc.toObject()) };
  },
);
route(
  "patch",
  variants + "/:variantId",
  "store.manager",
  partial(variantFields),
  async (input, { store, resourceId, req }) => {
    const product = await ownedProduct(store._id, resourceId);
    const doc = await Variant.findOneAndUpdate(
      {
        _id: req.params.variantId,
        store: store._id,
        product: product._id,
        deletedAt: null,
      },
      { $set: input },
      { returnDocument: "after" },
    ).lean();
    return { status: 200, data: view(requireValue(doc)) };
  },
);
route(
  "delete",
  variants + "/:variantId",
  "store.manager",
  empty,
  async (_, { store, resourceId, req }) => {
    const product = await ownedProduct(store._id, resourceId);
    const doc = await Variant.findOne({
      _id: req.params.variantId,
      store: store._id,
      product: product._id,
      deletedAt: null,
    });
    if (!doc) throw new ApiError(404, "VARIANT_NOT_FOUND");
    if (
      (await hasStock(store._id, [doc._id])) ||
      (await hasReturnableStock(store._id, { variant: doc._id }))
    )
      throw new ApiError(409, "STOCK_EXISTS");
    doc.deletedAt = new Date();
    await Balance.updateMany(
      { store: store._id, variant: doc._id, deletedAt: null },
      { deletedAt: doc.deletedAt },
    );
    await doc.save();
    return { status: 204 };
  },
);
route(
  "post",
  images,
  "store.manager",
  imageFields,
  async (input, { store, resourceId }) => {
    const product = await ownedProduct(store._id, resourceId);
    if (product.images.length >= 10) throw new ApiError(422, "IMAGE_LIMIT");
    const image = product.images.create(input);
    product.images.push(image);
    await product.save();
    return { status: 201, data: { id: image._id, ...input } };
  },
);
route(
  "delete",
  images + "/:imageId",
  "store.manager",
  empty,
  async (_, { store, resourceId, req }) => {
    const product = await ownedProduct(store._id, resourceId);
    const image = product.images.id(String(req.params.imageId));
    if (!image) throw new ApiError(404, "IMAGE_NOT_FOUND");
    await ProductImage.deleteOne({ _id: image._id, product: product._id });
    image.deleteOne();
    await product.save();
    return { status: 204 };
  },
);

route(
  "post",
  images + "/upload",
  "store.manager",
  z.strictObject({
    content: z.string().min(4).base64(),
    alt: field(200),
  }),
  async ({ content, alt }, { store, resourceId }) => {
    const product = await ownedProduct(store._id, resourceId);
    if (product.images.length >= 10) throw new ApiError(422, "IMAGE_LIMIT");
    const input = Buffer.from(content, "base64");
    if (input.length > 2 * 1024 * 1024)
      throw new ApiError(413, "BODY_TOO_LARGE");
    const imageId = new Types.ObjectId();
    const url = "/api/v1/media/products/" + imageId;
    const bytes = await normalizeImage(input);
    await ProductImage.create({
      _id: imageId,
      store: store._id,
      product: product._id,
      bytes,
    });
    product.images.push({ _id: imageId, url, alt });
    await product.save();
    return { status: 201, data: { id: imageId, url, alt } };
  },
);

// Sharp exposes WebP frame counts, but APNG declares animation in a control chunk before IDAT.
function animatedPng(input: Buffer) {
  for (
    let offset = 8;
    offset + 12 <= input.length;
    offset += 12 + input.readUInt32BE(offset)
  ) {
    const type = input.toString("latin1", offset + 4, offset + 8);
    if (type === "acTL") return true;
    if (type === "IDAT") break;
  }
  return false;
}

async function normalizeImage(input: Buffer) {
  try {
    const image = sharp(input, { limitInputPixels: 16000000 });
    const { format, pages } = await image.metadata();
    if (format === "png" && animatedPng(input)) throw new Error();
    if (!["jpeg", "png", "webp"].includes(format) || (pages && pages > 1))
      throw new Error();
    return await image
      .rotate()
      .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
      .webp()
      .toBuffer();
  } catch {
    throw new ApiError(422, "INVALID_IMAGE");
  }
}

paths["/media/products/{id}"] = {
  get: {
    summary: "Read a published product image",
    parameters: [
      { in: "path", name: "id", required: true, schema: z.toJSONSchema(id) },
    ],
    security: [],
    responses: {
      200: {
        description: "WebP image",
        content: {
          "image/webp": { schema: { type: "string", format: "binary" } },
        },
      },
      404: { description: "Unknown or unpublished image" },
    },
  },
};
router.get("/media/products/:id", async (req, res) => {
  const key = id.safeParse(req.params.id);
  if (!key.success) throw new ApiError(400, "INVALID_ID");
  const image = await ProductImage.findById(key.data);
  if (
    !image ||
    !(await Store.exists({
      _id: image.store,
      status: "ACTIVE",
      deletedAt: null,
    }))
  )
    throw new ApiError(404, "IMAGE_NOT_FOUND");
  res
    .type("image/webp")
    .set("Cross-Origin-Resource-Policy", "cross-origin")
    .send(image.bytes);
});
