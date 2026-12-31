import mongoose from "mongoose";
import { redis } from "./database";

let stopping = false;
export function beginShutdown() {
  stopping = true;
}
export function live() {
  return !stopping;
}

function workerKey() {
  return "ecom:worker:" + mongoose.connection.name;
}
export async function heartbeat() {
  await redis.set(workerKey(), "online", { EX: 45 });
}

async function dependencies() {
  if (!redis.isReady || mongoose.connection.readyState !== 1) return false;
  const [hello, worker] = await Promise.all([
    mongoose.connection.db!.admin().command({ hello: 1 }),
    redis.get(workerKey()),
  ]);
  if (!hello.setName || !hello.isWritablePrimary || !worker) return false;
  const indexes = await Promise.all(
    Object.values(mongoose.models).map((model) => model.diffIndexes()),
  );
  return indexes.every((result) => result.toCreate.length === 0);
}

// Share one in-flight probe so concurrent checks cannot multiply index scans.
let probe: Promise<boolean> | undefined;
export async function ready() {
  if (stopping) return false;
  probe ??= dependencies()
    .catch(() => false)
    .finally(() => {
      probe = undefined;
    });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      probe,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
