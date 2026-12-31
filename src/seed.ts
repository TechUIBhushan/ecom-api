import { seedCatalog } from "./modules/catalog/seed";
import { z } from "zod";
import { connect, disconnect } from "./platform/database";
import { seedAccess } from "./modules/access/bootstrap";
async function run() {
  const email = z.email().max(254).toLowerCase().parse(process.env.ADMIN_EMAIL);
  const password = z
    .string()
    .min(12)
    .max(128)
    .parse(process.env.ADMIN_PASSWORD);
  await connect();
  await seedAccess(email, password);
  if (process.env.SEED_CATALOG === "true") await seedCatalog(email);
}
run()
  .catch(() => {
    console.error(
      "Seed failed. Check credentials, account conflicts and database availability.",
    );
    process.exitCode = 1;
  })
  .finally(disconnect);
