import { createHash } from "node:crypto";
import { z } from "zod";
import { field, route } from "../../platform/http";
import { ApiError, requireValue } from "../../platform/errors";
import { LocalIntent } from "../../adapters/local";
import { Shipment } from "../orders/models";
import { advanceShipment } from "../orders/shipping";
import { ProviderEvent, Payment } from "./models";
import { settle } from "./settlement";

const common = {
  eventId: field(200),
  occurredAt: z.iso
    .datetime()
    .refine((time) => Date.parse(time) <= Date.now() + 300000),
};
const ack = { status: 200, data: { acknowledged: true } };
async function duplicate(channel: string, event: { eventId: string }) {
  const key = { provider: "local", channel, eventId: event.eventId };
  const digest = createHash("sha256")
    .update(JSON.stringify(event))
    .digest("hex");
  const previous = await ProviderEvent.findOne(key);
  if (previous && previous.digest !== digest)
    throw new ApiError(409, "EVENT_CONFLICT");
  if (previous) return true;
  await ProviderEvent.create({ ...key, digest });
  return false;
}
route(
  "post",
  "/webhooks/payments/:provider",
  "public",
  z.strictObject({
    ...common,
    type: z.enum(["CAPTURED", "FAILED"]),
    merchantRef: field(),
    providerRef: field(200),
    amount: z.int().nonnegative(),
    currency: field(3),
  }),
  async (event, { transaction }) => {
    if (await duplicate("payments", event)) return ack;
    const payment = await Payment.findOne({
      provider: "local",
      merchantRef: event.merchantRef,
    });
    const intent = await LocalIntent.findOne({
      merchantRef: event.merchantRef,
      providerRef: event.providerRef,
      amount: event.amount,
      currency: event.currency,
    });
    if (!payment || !intent) throw new ApiError(409, "PAYMENT_MISMATCH");
    // Capture is definitive even if a failure had already released the hold.
    if (intent.status !== "CAPTURED" && intent.status !== event.type) {
      intent.status = event.type;
      await intent.save();
    }
    await settle(
      requireValue(transaction, 500),
      payment,
      intent,
      event.type === "CAPTURED" ? new Date(event.occurredAt) : undefined,
    );
    return ack;
  },
);
route(
  "post",
  "/webhooks/shipping/:provider",
  "public",
  z.strictObject({
    ...common,
    tracking: field(),
    status: z.enum(["IN_TRANSIT", "DELIVERED"]),
  }),
  async (event) => {
    if (await duplicate("shipping", event)) return ack;
    const shipment = await Shipment.findOne({
      provider: "local",
      tracking: event.tracking,
    });
    if (!shipment) throw new ApiError(404, "SHIPMENT_NOT_FOUND");
    const at = new Date(event.occurredAt);
    if (shipment.status === "DELIVERED" || at < shipment.eventAt) return ack;
    if (shipment.status === event.status) {
      shipment.eventAt = at;
      await shipment.save();
    } else await advanceShipment(shipment, event.status, at);
    return ack;
  },
);
