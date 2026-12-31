import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import { dispatchPayment, dispatchRefund } from "../../adapters/local";
import { Audit } from "../../platform/models";
import { Notification, Order } from "../orders/models";
import { DispatchJob, Payment, Refund } from "./models";

const leaseMs = 60_000;
const maxAttempts = 8;
export async function dispatchNext() {
  const lease = randomUUID();
  const job = await DispatchJob.findOneAndUpdate(
    {
      state: { $in: ["READY", "LEASED"] },
      dueAt: { $lte: new Date() },
    },
    { $set: { state: "LEASED", lease, dueAt: new Date(Date.now() + leaseMs) } },
    { sort: { dueAt: 1, _id: 1 }, returnDocument: "after" },
  );
  if (!job) return false;
  const claim = { _id: job._id, lease, state: "LEASED" as const };
  try {
    const refund =
      job.kind === "REFUND" ? await Refund.findById(job.resource) : null;
    if (job.kind === "REFUND" && !refund) throw new Error("Missing refund");
    const payment = await Payment.findById(refund?.payment ?? job.resource);
    if (!payment) throw new Error("Missing payment");
    const receipt = refund
      ? await dispatchRefund(payment, refund)
      : await dispatchPayment(payment);
    await mongoose.connection.transaction(async () => {
      const result = await DispatchJob.updateOne(claim, {
        $set: { state: "DONE" },
        $unset: { lease: 1 },
      });
      if (!result.matchedCount) return;
      if (!refund) {
        const update = await Payment.updateOne(
          {
            _id: payment._id,
            $or: [{ providerRef: null }, { providerRef: receipt.providerRef }],
          },
          { providerRef: receipt.providerRef },
        );
        if (!update.matchedCount) throw new Error("Payment reference mismatch");
        return;
      }
      const order = await Order.findById(refund.order);
      if (!order) throw new Error("Missing order");
      const update = await Refund.updateOne(
        { _id: refund._id, status: { $in: ["PENDING", "FAILED"] } },
        {
          status: "SETTLED",
          settledAt: receipt.createdAt,
          providerRef: receipt.providerRef,
        },
      );
      if (!update.matchedCount) throw new Error("Unexpected refund state");
      await Audit.create({
        store: order.store,
        action: "refund.settled",
        resourceId: refund.id,
        requestId: job.id,
      });
      await Notification.create({
        user: order.user,
        key: "refund:" + refund.id + ":settled",
        message: "Refund settled for order " + order.id + ".",
      });
    });
  } catch {
    const attempts = job.attempts + 1;
    const exhausted = attempts >= maxAttempts;
    await mongoose.connection.transaction(async () => {
      const result = await DispatchJob.updateOne(claim, {
        $set: {
          attempts,
          state: exhausted ? "DEAD" : "READY",
          dueAt: new Date(Date.now() + Math.min(600_000, 1000 * 2 ** attempts)),
        },
        $unset: { lease: 1 },
      });
      if (!result.matchedCount || !exhausted) return;
      if (job.kind === "REFUND")
        await Refund.updateOne(
          { _id: job.resource, status: "PENDING" },
          { status: "FAILED" },
        );
      await Audit.create({
        action: "dispatch.dead",
        resourceId: job.id,
        requestId: job.id,
      });
    });
    if (exhausted) console.error("Provider job needs reconciliation", job.id);
  }
  return true;
}

// Retrying a dead job preserves the original merchant reference and allocation.
export async function retryDispatch(jobId: string) {
  const result = await DispatchJob.updateOne(
    { _id: jobId, state: "DEAD" },
    { state: "READY", attempts: 0, dueAt: new Date() },
  );
  return result.modifiedCount === 1;
}
