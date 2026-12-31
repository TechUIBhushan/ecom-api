import { empty, route } from "../../platform/http";
import { ApiError } from "../../platform/errors";
import { live, ready } from "../../platform/health";

route("get", "/health", "public", empty, async () => {
  if (!live()) throw new ApiError(503, "SHUTTING_DOWN");
  return { status: 200, data: { status: "UP" } };
});
route("get", "/ready", "public", empty, async () => {
  if (!(await ready())) throw new ApiError(503, "UNAVAILABLE");
  return { status: 200, data: { status: "READY" } };
});
