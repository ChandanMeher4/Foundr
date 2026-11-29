import AuditLog from "../../models/AuditLog";
import Project from "../../models/Project";
import { transitionPaymentStatus } from "./state-machine";
import type {
  LeanProjectWithReservations,
  ProjectReservationRecord,
} from "./types";

/**
 * Atomically releases any reservations whose `expiresAt <= now` on a single project
 * using an aggregation pipeline update so `reservedFunding` never drifts or goes negative.
 */
export async function releaseExpiredReservationsForProject(
  projectId: string,
  options?: { syncPaymentStatus?: boolean },
): Promise<ProjectReservationRecord[]> {
  const now = new Date();
  const before = await Project.findOneAndUpdate(
    {
      _id: projectId,
      "reservations.expiresAt": { $lte: now },
    },
    [
      {
        $set: {
          reservations: {
            $filter: {
              input: { $ifNull: ["$reservations", []] },
              as: "r",
              cond: { $gt: ["$$r.expiresAt", now] },
            },
          },
        },
      },
      {
        $set: {
          reservedFunding: {
            $sum: {
              $map: {
                input: "$reservations",
                as: "kept",
                in: "$$kept.amount",
              },
            },
          },
        },
      },
    ],
    { updatePipeline: true, returnDocument: "before" },
  ).lean<LeanProjectWithReservations | null>();

  if (!before?.reservations) {
    return [];
  }

  const removed = before.reservations.filter(
    (r) => new Date(r.expiresAt).getTime() <= now.getTime(),
  );

  if (options?.syncPaymentStatus !== false && removed.length > 0) {
    for (const r of removed) {
      await transitionPaymentStatus({
        reservationId: r.reservationId,
        to: "expired",
        logContext: "opportunistic_expiry",
      });
      await AuditLog.findOneAndUpdate(
        { investmentId: `resrel_${r.reservationId}` },
        {
          $setOnInsert: {
            investmentId: `resrel_${r.reservationId}`,
            eventType: "RESERVATION_RELEASED",
            projectId: before._id,
            userId: r.userId,
            amount: r.amount,
            idempotencyKey: r.idempotencyKey,
            ip: "system",
            metadata: {
              reason: "expired",
              orderId: r.razorpayOrderId,
              releasedAt: now.toISOString(),
            },
          },
        },
        { upsert: true },
      ).catch(() => {});
    }
  }

  return removed;
}

/**
 * Atomically removes a single reservationId from `Project.reservations[]`
 * and recomputes `reservedFunding` via aggregation pipeline update.
 */
export async function removeProjectReservationAtomic(
  projectId: string,
  reservationId: string,
): Promise<ProjectReservationRecord | null> {
  const before = await Project.findOneAndUpdate(
    {
      _id: projectId,
      "reservations.reservationId": reservationId,
    },
    [
      {
        $set: {
          reservations: {
            $filter: {
              input: { $ifNull: ["$reservations", []] },
              as: "r",
              cond: { $ne: ["$$r.reservationId", reservationId] },
            },
          },
        },
      },
      {
        $set: {
          reservedFunding: {
            $sum: {
              $map: {
                input: "$reservations",
                as: "kept",
                in: "$$kept.amount",
              },
            },
          },
        },
      },
    ],
    { updatePipeline: true, returnDocument: "before" },
  ).lean<LeanProjectWithReservations | null>();

  if (!before?.reservations) {
    return null;
  }

  return (
    before.reservations.find((r) => r.reservationId === reservationId) ?? null
  );
}
