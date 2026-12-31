import mongoose from "mongoose";
import { User, active } from "../../platform/models";
import { Store } from "../stores/models";
import { Category, Brand, Product, Variant } from "./models";

export async function seedCatalog(email: string) {
  await mongoose.connection.transaction(async () => {
    const owner = await User.findOneAndUpdate(
      { email, ...active, verifiedAt: { $ne: null } },
      { $inc: { __v: 1 } },
      { timestamps: false },
    );
    if (!owner) throw new Error("Active seed administrator required");
    const slug = "sample-stationery";
    const existing = await Store.findOne({ slug, deletedAt: null });
    if (existing) {
      if (!existing.owner.equals(owner._id))
        throw new Error("Sample store slug is already in use");
      return;
    }
    const store = await Store.create({
      owner: owner._id,
      slug,
      name: "Sample Stationery",
      shippingFee: 4900,
      status: "ACTIVE",
    });
    const category = await Category.findOneAndUpdate(
      { slug: "notebooks", deletedAt: null },
      { $setOnInsert: { name: "Notebooks" } },
      { upsert: true, returnDocument: "after" },
    );
    const brand = await Brand.findOneAndUpdate(
      { slug: "paper-grove", deletedAt: null },
      { $setOnInsert: { name: "Paper Grove" } },
      { upsert: true, returnDocument: "after" },
    );
    const product = await Product.create({
      store: store._id,
      category: category._id,
      brand: brand._id,
      name: "A5 dotted notebook",
      description: "Hardcover with 160 dotted pages.",
      taxBps: 1200,
    });
    await Variant.create({
      store: store._id,
      product: product._id,
      sku: "PG-A5-NAVY",
      label: "Navy",
      price: 24900,
    });
  });
}
