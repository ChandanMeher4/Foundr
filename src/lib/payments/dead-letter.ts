import type { Job } from "bullmq";
import dbConnect from "../db";
import { sendAppEmail } from "../email";
import { PAYMENTS_QUEUE } from "../queue";
import DeadLetter from "../../models/DeadLetter";

function sanitizeDeadLetterData(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (/secret|token|signature|card|cvv|password/i.test(k)) continue;
    copy[k] = v;
  }
  return copy;
}

/**
 * Writes permanently failed BullMQ `payments` jobs into MongoDB DeadLetter collection
 * (protecting Redis 30MB memory), alerts ADMIN_EMAIL, and logs loudly.
 */
export async function recordPaymentsDeadLetter(
  job: Pick<Job, "id" | "name" | "data" | "attemptsMade" | "opts">,
  err: Error,
): Promise<boolean> {
  const maxAttempts = job.opts?.attempts ?? 5;
  if (job.attemptsMade < maxAttempts) {
    return false;
  }

  await dbConnect();
  const jobId = String(job.id ?? `${job.name}_${Date.now()}`);
  const safeData = sanitizeDeadLetterData(job.data);

  await DeadLetter.findOneAndUpdate(
    { queue: PAYMENTS_QUEUE, jobId },
    {
      $setOnInsert: {
        queue: PAYMENTS_QUEUE,
        jobName: job.name,
        jobId,
        data: safeData,
        error: err.message || "Unknown error",
        stack: err.stack?.slice(0, 2000),
        failedAt: new Date(),
        status: "open",
      },
    },
    { upsert: true, returnDocument: "after" },
  );

  console.error(
    `[DLQ CRITICAL] Payments job exhausted retries -> stored in MongoDB DeadLetter (${job.name} / ${jobId}): ${err.message}`,
  );

  const adminEmail = process.env.ADMIN_EMAIL?.trim();
  if (adminEmail) {
    try {
      await sendAppEmail({
        to: adminEmail,
        subject: `[DLQ Alert] Payments job failed permanently: ${job.name}`,
        html: `
          <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
            <h2 style="color: #dc2626;">Dead-Letter Job Recorded</h2>
            <p><strong>Queue:</strong> ${PAYMENTS_QUEUE}</p>
            <p><strong>Job Name:</strong> ${job.name}</p>
            <p><strong>Job ID:</strong> <code>${jobId}</code></p>
            <p><strong>Error:</strong> ${err.message}</p>
            <p>Inspect and replay or discard from the Admin Console.</p>
          </div>
        `,
      });
    } catch (emailErr) {
      console.error("[DLQ Alert Email Error]:", emailErr);
    }
  }

  return true;
}
