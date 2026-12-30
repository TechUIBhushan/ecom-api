import { Role, User, active } from "../../platform/models";
import { ApiError } from "../../platform/errors";

export const rootName = "Administrator";
// Updating the same document serializes concurrent admin demotions.
export async function ensureAdministrator() {
  const root = await Role.findOneAndUpdate(
    { name: rootName, deletedAt: null },
    { $inc: { __v: 1 } },
  );
  if (
    root &&
    !(await User.exists({
      ...active,
      verifiedAt: { $ne: null },
      roles: root._id,
    }))
  )
    throw new ApiError(409, "LAST_ADMIN");
}
