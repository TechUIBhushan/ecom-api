import nodemailer from "nodemailer";
import { randomUUID } from "node:crypto";
import { config } from "../../platform/config";
import { Mail } from "../../platform/models";
import { open } from "../../platform/secrets";

const smtp = nodemailer.createTransport(config.SMTP_URL);
export async function deliverNext() {
  const lease = randomUUID();
  const job = await Mail.findOneAndUpdate(
    { dueAt: { $lte: new Date() }, attempts: { $lt: 8 } },
    { lease, dueAt: new Date(Date.now() + 300000), $inc: { attempts: 1 } },
    { sort: { dueAt: 1 }, returnDocument: "after" },
  ).select("+payloadCipher");
  if (!job) return false;
  const filter = { _id: job._id, lease };
  try {
    const { email, purpose, token } = JSON.parse(open(job.payloadCipher));
    const verify = purpose === "VERIFY";
    const subject = verify ? "Verify your email" : "Reset your password";
    const action = verify ? "verify-email" : "reset-password";
    await smtp.sendMail({
      from: config.MAIL_FROM,
      to: email,
      subject,
      text:
        subject +
        (config.WEB_ORIGIN
          ? " at " + config.WEB_ORIGIN + "/" + action
          : " using POST /api/v1/auth/" + action) +
        (verify
          ? " with your registration password and"
          : " with your new password and") +
        " this single-use token:\n" +
        token,
    });
    await Mail.deleteOne(filter);
  } catch {
    await Mail.updateOne(filter, {
      dueAt: new Date(Date.now() + 1000 * 2 ** job.attempts),
    });
    console.error("Mail delivery failed", job.id, job.attempts);
  }
  return true;
}
