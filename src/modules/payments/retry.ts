import { connect, disconnect } from "../../platform/database";
import { retryDispatch } from "./jobs";

async function main() {
  const id = process.argv[2];
  if (!id || !/^[a-f0-9]{24}$/i.test(id))
    throw new Error("Pass a dispatch job ID");
  await connect();
  if (!(await retryDispatch(id)))
    throw new Error("No dead job found for that ID");
  console.log("Dispatch queued for retry");
}
main()
  .catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(disconnect);
