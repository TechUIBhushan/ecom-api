import { beginShutdown } from "./platform/health";
import { app } from "./app";
import { config } from "./platform/config";
import { connect, disconnect } from "./platform/database";
async function start() {
  await connect();
  const server = app.listen(config.PORT, () =>
    console.log("Listening on port", config.PORT),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      beginShutdown();
      server.close(() => void disconnect());
    });
}
start().catch(async () => {
  console.error("Cannot start API");
  await disconnect();
  process.exitCode = 1;
});
