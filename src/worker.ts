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
  while (running) {
    if (!(await deliverNext())) await wait(1000);
  }
}
main()
  .catch(() => {
    console.error("Mail worker stopped unexpectedly");
    process.exitCode = 1;
  })
  .finally(disconnect);
