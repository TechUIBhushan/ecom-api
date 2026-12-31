import { randomUUID } from "node:crypto";
import { LocalIntent } from "./local";
import { localKey, sign } from "./signature";
import { config } from "../platform/config";
import { connect, disconnect } from "../platform/database";

async function main() {
  localKey();
  const [paymentRef, type, mode] = process.argv.slice(2);
  if (
    !paymentRef ||
    !/^pay-[a-f0-9]{24}$/.test(paymentRef) ||
    (type !== "CAPTURED" && type !== "FAILED") ||
    (mode !== undefined && mode !== "verify")
  )
    throw new Error(
      "Usage: npm run payments:simulate -- <merchantRef> CAPTURED|FAILED [verify]",
    );
  await connect();
  const updated = await LocalIntent.findOneAndUpdate(
    {
      merchantRef: paymentRef,
      status: { $ne: "CAPTURED" },
    },
    { status: type },
    { returnDocument: "after" },
  );
  // A retry must preserve the original capture timestamp.
  const intent = updated ?? (type === "CAPTURED"
    ? await LocalIntent.findOne({ merchantRef: paymentRef, status: "CAPTURED" })
    : null);
  if (!intent) throw new Error("No matching intent or already captured");
  if (mode === "verify") {
    console.log("Provider reference:", intent.providerRef);
    return;
  }
  const body = JSON.stringify({
    eventId: randomUUID(),
    type,
    merchantRef: intent.merchantRef,
    providerRef: intent.providerRef,
    amount: intent.amount,
    currency: intent.currency,
    occurredAt: intent.updatedAt.toISOString(),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const res = await fetch(
    "http://127.0.0.1:" + config.PORT + "/api/v1/webhooks/payments/local",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Provider-Timestamp": timestamp,
        "X-Provider-Signature": sign(
          "payments",
          timestamp,
          Buffer.from(body),
        ).toString("hex"),
      },
      body,
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!res.ok)
    throw new Error(
      "Webhook rejected (" +
        res.status +
        "). Retry or verify provider reference " +
        intent.providerRef +
        ".",
    );
  console.log("Webhook accepted");
}
main()
  .catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(disconnect);
