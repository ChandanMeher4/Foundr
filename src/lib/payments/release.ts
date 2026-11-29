import dbConnect from "../db";
import { getRazorpayClient } from "../razorpay";
import AuditLog from "../../models/AuditLog";
import Payment from "../../models/Payment";
import Project from "../../models/Project";
import { finalizePayment } from "./finalize";
import { removeProjectReservationAtomic } from "./reservations";
import { transitionPaymentStatus } from "./state-machine";
import type { LeanPaymentDoc, ProjectReservationRecord } from "./types";

/**
 * Releases a pending reservation (delayed job or 5-minute reaper) after verifying at Razorpay
 * that the order has NOT been paid. Finalizes instead if Razorpay reports status === "paid".
 */
export async function releaseReservation(input: {
  projectId: string;
  reservationId: string;
  orderId?: string;
}): Promise<{
  action: "released" | "finalized_instead" | "noop";
  reason?: string;
}> {
  await dbConnect();

  const existingProject = await Project.findOne({
    _id: input.projectId,
    "reservations.reservationId": input.reservationId,
  })
    .select("reservations")
    .lean<{ reservations?: ProjectReservationRecord[] } | null>();

  const pendingReservation = existingProject?.reservations?.find(
    (r) => r.reservationId === input.reservationId,
  );

  if (!pendingReservation) {
    return { action: "noop", reason: "reservation_already_gone" };
  }

  const existingPayment = await Payment.findOne({
    reservationId: input.reservationId,
  }).lean<LeanPaymentDoc | null>();

  if (existingPayment?.status === "captured") {
    return { action: "noop", reason: "payment_already_captured" };
  }

  const effectiveOrderId =
    input.orderId || pendingReservation.razorpayOrderId || existingPayment?.orderId;

  if (effectiveOrderId) {
    const { client } = getRazorpayClient();
    const order = await client.orders.fetch(effectiveOrderId);
    const orderPayments = await client.orders.fetchPayments(effectiveOrderId);
    const items = orderPayments.items || [];
    const capturedItem = items.find((item) => item.status === "captured");
    const authorizedItem = items.find((item) => item.status === "authorized");

    if (order.status === "paid" && capturedItem) {
      const fin = await finalizePayment({
        reservationId: input.reservationId,
        orderId: effectiveOrderId,
        paymentId: capturedItem.id,
        amountPaise: capturedItem.amount,
        currency: capturedItem.currency,
        webhookOrderId: capturedItem.order_id,
        requireOrderPaid: true,
        source: "release_check",
      });
      if (
        fin.status === "finalized" ||
        fin.status === "finalized_late" ||
        fin.status === "already_finalized"
      ) {
        return { action: "finalized_instead", reason: "razorpay_order_paid" };
      }
      return { action: "noop", reason: fin.status };
    }

    const notYetExpired =
      new Date(pendingReservation.expiresAt).getTime() > Date.now();
    const isAuthorizedOnly =
      existingPayment?.status === "authorized" ||
      Boolean(authorizedItem) ||
      (order.status === "paid" && !capturedItem);

    if (isAuthorizedOnly && notYetExpired) {
      return { action: "noop", reason: "awaiting_capture" };
    }
  }

  const removed = await removeProjectReservationAtomic(
    input.projectId,
    input.reservationId,
  );
  if (!removed) {
    return { action: "noop", reason: "concurrent_removal" };
  }

  if (existingPayment) {
    await transitionPaymentStatus({
      reservationId: input.reservationId,
      to: "expired",
      logContext: "release_reservation",
    });
  }

  await AuditLog.findOneAndUpdate(
    { investmentId: `resrel_${input.reservationId}` },
    {
      $setOnInsert: {
        investmentId: `resrel_${input.reservationId}`,
        eventType: "RESERVATION_RELEASED",
        projectId: input.projectId,
        userId: removed.userId,
        amount: removed.amount,
        idempotencyKey: removed.idempotencyKey,
        ip: "worker",
        metadata: {
          reservationId: input.reservationId,
          orderId: effectiveOrderId,
          orphanWithoutPaymentDoc: !existingPayment,
          releasedAt: new Date().toISOString(),
        },
      },
    },
    { upsert: true },
  );

  return { action: "released" };
}
