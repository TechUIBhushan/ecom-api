import { heartbeat } from "./platform/health";
import { dispatchNext } from "./modules/payments/jobs";
import { expireHolds } from "./modules/orders/cancellation";
import { setTimeout as wait } from "node:timers/promises";
import { connect, disconnect } from "./platform/database";
import { deliverNext } from "./modules/auth/mail";

async function main() {
  await connect();
  let running = true;
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => {
      running = false;
    });
  let nextHeartbeat = 0;
  let nextExpiryScan = 0;
  while (running) {
    if (Date.now() >= nextExpiryScan) {
      await expireHolds();
      nextExpiryScan = Date.now() + 30_000;
    }
    const dispatched = await dispatchNext();
    const delivered = await deliverNext();
    if (Date.now() >= nextHeartbeat) {
      try {
        await heartbeat();
      } catch {
        // MongoDB jobs can continue while Redis reconnects.
        console.error("Worker heartbeat unavailable");
      }
      nextHeartbeat = Date.now() + 10000;
    }
    if (!dispatched && !delivered) await wait(1000);
  }
}
main()
  .catch(() => {
    console.error("Worker stopped unexpectedly");
    process.exitCode = 1;
  })
  .finally(disconnect);
