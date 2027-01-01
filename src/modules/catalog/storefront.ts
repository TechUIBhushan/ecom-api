import mongoose from "mongoose";
import argon2 from "argon2";
import { User, active } from "../../platform/models";
import { Store } from "../stores/models";
import { Warehouse } from "../inventory/models";
import { adjust } from "../inventory/stock";
import { Coupon } from "../cart/models";
import { Category, Brand, Product, Variant } from "./models";

type Item = [number, string, string, string, string, number];
const shops: { name: string; slug: string; items: Item[] }[] = [
  {
    name: "Field Supply",
    slug: "field-supply",
    items: [
      [
        1,
        "Trail flask",
        "Drinkware",
        "Forest",
        "A reusable insulated bottle with a brushed steel cap.",
        1199,
      ],
      [
        3,
        "Round sunglasses",
        "Accessories",
        "Black",
        "Glossy round frames with dark lenses and slim arms.",
        1499,
      ],
      [
        4,
        "Canvas zip pouch",
        "Bags",
        "Olive",
        "A compact canvas organiser for cables, pens and travel essentials.",
        499,
      ],
      [
        5,
        "Fold wallet",
        "Accessories",
        "Cognac",
        "A slim leather bifold with contrast edge stitching.",
        1299,
      ],
      [
        6,
        "Market tote",
        "Bags",
        "Cobalt",
        "A roomy cotton canvas carryall with two long shoulder straps.",
        899,
      ],
    ],
  },
  {
    name: "Still Studio",
    slug: "still-studio",
    items: [
      [
        0,
        "Terracotta pitcher",
        "Ceramics",
        "Clay",
        "A sculpted earthenware jug with a curved handle and narrow neck.",
        1599,
      ],
      [
        2,
        "Stripe throw",
        "Textiles",
        "Ochre",
        "Soft woven cotton with cream stripes and a fringed hem.",
        2199,
      ],
      [
        7,
        "Dome table lamp",
        "Lighting",
        "Butter",
        "A rounded metal shade casts a warm pool of light over a desk or bedside table.",
        2999,
      ],
      [
        8,
        "Speckled mug",
        "Ceramics",
        "Oat",
        "A stoneware cup with a speckled glaze and oversized handle.",
        649,
      ],
    ],
  },
];

async function account(name: string, email: string, password: string) {
  const existing = await User.findOne({
    email,
    ...active,
    verifiedAt: { $ne: null },
  }).select("+passwordHash");
  if (existing) {
    if (
      !(await argon2.verify(existing.passwordHash, password)) ||
      existing.roles.length
    )
      throw new Error("Seed account conflict");
    return existing;
  }
  return User.create({
    name,
    email,
    verifiedAt: new Date(),
    passwordHash: await argon2.hash(password),
  });
}

export async function seedStorefront(
  ownerPassword: string,
  customerPassword: string,
) {
  await mongoose.connection.transaction(async () => {
    const owner = await account(
      "Shop Owner",
      "owner@example.test",
      ownerPassword,
    );
    await account("Customer", "customer@example.test", customerPassword);
    for (const { name, slug, items } of shops) {
      const existing = await Store.findOne({ slug, deletedAt: null });
      if (existing) {
        if (!existing.owner.equals(owner._id))
          throw new Error("Seed store conflict");
        continue;
      }
      const store = await Store.create({
        name,
        slug,
        owner: owner._id,
        status: "ACTIVE",
        shippingFee: 4900,
      });
      const brand = await Brand.findOneAndUpdate(
        { slug, deletedAt: null },
        { $setOnInsert: { name } },
        { upsert: true, returnDocument: "after" },
      );
      const warehouse = await Warehouse.create({
        store: store._id,
        name: "Main",
        recipient: "Receiving",
        phone: "0000000000",
        line1: "1 Market Road",
        city: "Pune",
        region: "Maharashtra",
        postalCode: "411001",
        country: "IN",
      });
      await Coupon.create({
        store: store._id,
        code: "WELCOME10",
        discountBps: 1000,
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 365 * 86400000),
      });
      for (const [image, title, type, label, description, rupees] of items) {
        const category = await Category.findOneAndUpdate(
          { slug: type.toLowerCase(), deletedAt: null },
          { $setOnInsert: { name: type } },
          { upsert: true, returnDocument: "after" },
        );
        const product = await Product.create({
          store: store._id,
          brand: brand._id,
          category: category._id,
          name: title,
          description,
          taxBps: 1200,
          images: [
            {
              url: "/api/v1/media/item-" + image + ".webp",
              alt: label + " " + title.toLowerCase(),
            },
          ],
        });
        for (const count of image === 8 ? [1, 2] : [1]) {
          const variant = await Variant.create({
            store: store._id,
            product: product._id,
            sku: slug + "-" + image + "-" + count,
            label: count === 1 ? label : label + " · Set of two",
            price: rupees * 100 * count,
          });
          await adjust(
            {
              store: store._id,
              warehouse: warehouse._id,
              variant: variant._id,
            },
            owner._id,
            20,
            "Opening stock",
            "available",
          );
        }
      }
    }
  });
}
