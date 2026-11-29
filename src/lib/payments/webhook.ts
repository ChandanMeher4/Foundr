import dbConnect from "../db";
import Payment from "../../models/Payment";
import WebhookEvent from "../../models/WebhookEvent";
import { finalizePayment } from "./finalize";
import { transitionPaymentStatus } from "./state-machine";
import type { LeanPaymentDoc, RazorpayWebhookPayload } from "./types";

/**
 * Worker handler for stored WebhookEvent documents inside the outbox.
 */
export async function processWebhookEventById(
  eventId: string,
): Promise<{ handled: boolean; event?: string; detail?: string }> {
  await dbConnect();

  const webhookDoc = await WebhookEvent.findOneAndUpdate(
    { eventId },
    { $inc: { attempts: 1 } },
    { returnDocument: "after" },
  ).lean<{
    eventId: string;
    event: string;
    payload: RazorpayWebhookPayload;
    processedAt?: Date | null;
  } | null>();

  if (!webhookDoc) {
    throw new Error(`WebhookEvent not found for eventId=${eventId}`);
  }
  if (webhookDoc.processedAt) {
    return { handled: true, event: webhookDoc.event, detail: "already_processed" };
  }

  const body = webhookDoc.payload || {};
  const paymentEntity = body.payload?.payment?.entity;
  const orderEntity = body.payload?.order?.entity;
  const refundEntity = body.payload?.refund?.entity;

  const orderId = paymentEntity?.order_id || orderEntity?.id;
  const paymentId = paymentEntity?.id || refundEntity?.payment_id;
  const receiptReservationId =
    orderEntity?.receipt || paymentEntity?.notes?.reservationId;

  let payment: LeanPaymentDoc | null = null;
  if (orderId) {
    payment = await Payment.findOne({ orderId }).lean<LeanPaymentDoc | null>();
  }
  if (!payment && paymentId) {
    payment = await Payment.findOne({ paymentId }).lean<LeanPaymentDoc | null>();
  }
  if (!payment && receiptReservationId) {
    payment = await Payment.findOne({
      reservationId: receiptReservationId,
    }).lean<LeanPaymentDoc | null>();
  }

  let detail = "ignored";

  switch (webhookDoc.event) {
    case "payment.authorized": {
      if (payment) {
        const res = await transitionPaymentStatus({
          reservationId: payment.reservationId,
          to: "authorized",
          ...(paymentId ? { setFields: { paymentId } } : {}),
          logContext: "webhook_payment_authorized",
        });
        detail = res ? "marked_authorized" : "transition_ignored";
      } else {
        detail = "payment_record_missing";
      }
      break;
    }

    case "payment.captured":
    case "order.paid": {
      const targetReservationId =
        payment?.reservationId || receiptReservationId;
      const targetOrderId = payment?.orderId || orderId;
      const amountPaise = paymentEntity?.amount ?? orderEntity?.amount;
      const currency = paymentEntity?.currency ?? orderEntity?.currency;
      const webhookOrderId = paymentEntity?.order_id || orderEntity?.id;
      const expectedProjectId =
        paymentEntity?.notes?.projectId || orderEntity?.notes?.projectId;
      const expectedUserId =
        paymentEntity?.notes?.userId || orderEntity?.notes?.userId;

      const fin = await finalizePayment({
        reservationId: targetReservationId,
        orderId: targetOrderId,
        paymentId,
        amountPaise,
        currency,
        webhookOrderId,
        expectedProjectId,
        expectedUserId,
        requireOrderPaid: webhookDoc.event === "order.paid",
        source:
          webhookDoc.event === "order.paid"
            ? "webhook_order_paid"
            : "webhook_payment_captured",
      });
      detail = fin.status;
      break;
    }

    case "payment.failed": {
      // Customer can retry on the same Razorpay order -> record failed but NEVER release reservation
      if (payment) {
        const res = await transitionPaymentStatus({
          reservationId: payment.reservationId,
          to: "failed",
          setFields: {
            ...(paymentId ? { paymentId } : {}),
            ...(paymentEntity?.error_description
              ? { lastError: paymentEntity.error_description }
              : {}),
          },
          logContext: "webhook_payment_failed",
        });
        detail = res ? "marked_failed_kept_reservation" : "transition_ignored";
      } else {
        detail = "payment_record_missing";
      }
      break;
    }

    case "refund.processed": {
      if (payment) {
        const res = await transitionPaymentStatus({
          reservationId: payment.reservationId,
          to: "refunded",
          setFields: {
            ...(refundEntity?.id ? { refundId: refundEntity.id } : {}),
            ...(paymentId ? { paymentId } : {}),
          },
          logContext: "webhook_refund_processed",
        });
        detail = res ? "marked_refunded" : "transition_ignored";
      } else {
        detail = "payment_record_missing";
      }
      break;
    }

    default:
      detail = `unhandled_event_${webhookDoc.event}`;
  }

  await WebhookEvent.updateOne(
    { eventId },
    { $set: { processedAt: new Date() } },
  );

  return { handled: true, event: webhookDoc.event, detail };
}
