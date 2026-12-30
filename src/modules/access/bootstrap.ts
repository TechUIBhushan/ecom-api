import mongoose from "mongoose";
import argon2 from "argon2";
import { User, Role, Permission } from "../../platform/models";
import { permissions } from "./policy";
import { rootName } from "./guard";

export async function seedAccess(email: string, password: string) {
  const passwordHash = await argon2.hash(password);
  await mongoose.connection.transaction(async () => {
    const ids = [];
    for (const code of permissions) {
      const permission = await Permission.findOneAndUpdate(
        { code },
        { $setOnInsert: { code, description: code.replace(".", " ") } },
        { upsert: true, returnDocument: "after" },
      );
      ids.push(permission._id);
    }
    const root = await Role.findOneAndUpdate(
      { name: rootName, deletedAt: null },
      { permissions: ids },
      { upsert: true, returnDocument: "after" },
    );
    const existing = await User.findOne({ email });
    if (existing) {
      if (
        existing.deletedAt ||
        !existing.roles.some((id) => id.equals(root._id))
      )
        throw new Error("Existing account cannot be promoted by seed");
      return;
    }
    await User.create({
      name: rootName,
      email,
      passwordHash,
      roles: [root._id],
      verifiedAt: new Date(),
    });
  });
}
