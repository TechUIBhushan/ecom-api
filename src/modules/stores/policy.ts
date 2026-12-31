import { Account } from "../../platform/models";
import { ApiError } from "../../platform/errors";
import { Store, Staff } from "./models";

export type StoreAccess = "store.owner" | "store.manager" | "store.staff";

export async function authorizeStore(
  actor: Account,
  storeId: string,
  access: StoreAccess,
  write: boolean,
) {
  const filter = { _id: storeId, deletedAt: null };
  // Serialize membership changes, retirement and catalog writes within a store.
  const store = write
    ? await Store.findOneAndUpdate(
        filter,
        { $inc: { __v: 1 } },
        { returnDocument: "after", timestamps: false },
      )
    : await Store.findOne(filter);
  if (!store) throw new ApiError(404, "STORE_NOT_FOUND");
  if (!store.owner.equals(actor._id)) {
    const member = await Staff.findOne({
      store: store._id,
      user: actor._id,
      deletedAt: null,
    });
    if (!member) throw new ApiError(404, "STORE_NOT_FOUND");
    if (
      access === "store.owner" ||
      (access === "store.manager" && member.role !== "MANAGER")
    )
      throw new ApiError(403, "FORBIDDEN");
  }
  if (write && store.status === "SUSPENDED")
    throw new ApiError(403, "STORE_SUSPENDED");
  return store;
}
