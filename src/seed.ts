import { seedStorefront } from "./modules/catalog/storefront";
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
  if (process.env.SEED_CATALOG === "true") {
    if (
      process.env.OWNER_PASSWORD !== undefined ||
      process.env.CUSTOMER_PASSWORD !== undefined
    ) {
      const secret = z.string().min(12).max(128);
      await seedStorefront(
        secret.parse(process.env.OWNER_PASSWORD),
        secret.parse(process.env.CUSTOMER_PASSWORD),
      );
    } else await seedCatalog(email);
  }
}
run()
  .catch(() => {
    console.error(
      "Seed failed. Check credentials, account conflicts and database availability.",
    );
    process.exitCode = 1;
  })
  .finally(disconnect);
