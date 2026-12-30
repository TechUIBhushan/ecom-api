import mongoose from "mongoose";
import { createClient } from "redis";
import { config } from "./config";
import "./models";

mongoose.set("transactionAsyncLocalStorage", true);
mongoose.set("runValidators", true);
export const redis = createClient({
  url: config.REDIS_URL,
  disableOfflineQueue: true,
});
redis.on("error", () => console.error("Redis unavailable"));
export async function connect() {
  await mongoose.connect(config.MONGO_URI);
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!hello.setName || !hello.isWritablePrimary)
    throw Error("Writable replica set required");
  await Promise.all(
    Object.values(mongoose.models).map((model) => model.init()),
  );
  await redis.connect();
}
export async function disconnect() {
  if (redis.isOpen) redis.destroy();
  await mongoose.disconnect();
}
