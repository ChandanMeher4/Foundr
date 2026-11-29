import type mongoose from "mongoose";
import type { Queue } from "bullmq";
import dbConnect from "../db";
import { sanitizeJobIdSegment } from "../razorpay";
import Project from "../../models/Project";
import WebhookEvent from "../../models/WebhookEvent";
import { releaseReservation } from "./release";
import type { ProjectReservationRecord } from "./types";

/**
 * Scheduled every 5 minutes (Asia/Kolkata):
 * (a) Releases expired project reservations (covering lost delayed jobs & orphan reservations)
 * (b) Re-enqueues WebhookEvents unprocessed for > 2 minutes onto `payments` queue
 */
export async function runPaymentsReaperSweep(
  paymentsQueue: Queue,
  options?: { now?: Date },
): Promise<{
  expiredReservationsProcessed: number;
  staleWebhooksReenqueued: number;
}> {
  await dbConnect();
  const now = options?.now ?? new Date();
  const twoMinutesAgo = new Date(now.getTime() - 2 * 60 * 1000);

  let expiredReservationsProcessed = 0;
  const projectsWithExpired = await Project.find({
    "reservations.expiresAt": { $lte: now },
  })
    .select("_id reservations")
    .lean<Array<{ _id: mongoose.Types.ObjectId; reservations?: ProjectReservationRecord[] }>>();

  for (const proj of projectsWithExpired) {
    const expired = (proj.reservations || []).filter(
      (r) => new Date(r.expiresAt).getTime() <= now.getTime(),
    );
    for (const r of expired) {
      await releaseReservation({
        projectId: proj._id.toString(),
        reservationId: r.reservationId,
        orderId: r.razorpayOrderId,
      });
      expiredReservationsProcessed++;
    }
  }

  let staleWebhooksReenqueued = 0;
  const staleEvents = await WebhookEvent.find({
    processedAt: null,
    receivedAt: { $lte: twoMinutesAgo },
  })
    .sort({ receivedAt: 1 })
    .limit(50)
    .select("eventId")
    .lean<Array<{ eventId: string }>>();

  for (const ev of staleEvents) {
    const jobId = `webhook_${sanitizeJobIdSegment(ev.eventId)}`;
    const existing = await paymentsQueue.getJob(jobId).catch(() => null);
    if (existing) {
      const state = await existing.getState().catch(() => null);
      if (state === "waiting" || state === "active" || state === "delayed") {
        continue;
      }
      await existing.remove().catch(() => {});
    }
    await paymentsQueue.add(
      "process-webhook",
      { eventId: ev.eventId },
      {
        attempts: 5,
        backoff: { type: "exponential", delay: 2000 },
        removeOnComplete: { count: 200 },
        removeOnFail: false,
        jobId,
      },
    );
    staleWebhooksReenqueued++;
  }

  return { expiredReservationsProcessed, staleWebhooksReenqueued };
}
