import Payment, {
  PAYMENT_STATUSES,
  type PaymentStatus,
} from "../../models/Payment";
import type { LeanPaymentDoc } from "./types";

export const ALLOWED_PAYMENT_TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> =
  {
    created: ["authorized", "captured", "failed", "expired"],
    authorized: ["captured", "failed", "expired"],
    failed: ["authorized", "captured", "expired"],
    expired: ["captured", "failed", "refund_pending"],
    captured: ["refund_pending", "refunded"],
    refund_pending: ["refunded"],
    refunded: [],
  };

/**
 * Transitions Payment status strictly according to ALLOWED_PAYMENT_TRANSITIONS.
 * Returns updated lean Payment on valid move; logs and ignores invalid transitions.
 */
export async function transitionPaymentStatus(input: {
  reservationId?: string;
  orderId?: string;
  to: PaymentStatus;
  setFields?: Record<string, unknown>;
  logContext?: string;
}): Promise<LeanPaymentDoc | null> {
  const selector = input.reservationId
    ? { reservationId: input.reservationId }
    : input.orderId
      ? { orderId: input.orderId }
      : null;

  if (!selector) {
    return null;
  }

  const allowedFrom = PAYMENT_STATUSES.filter((fromStatus) =>
    ALLOWED_PAYMENT_TRANSITIONS[fromStatus].includes(input.to),
  );

  if (allowedFrom.length === 0) {
    console.warn(
      `[Payment State WARNING] No source state permits transition to "${input.to}" (${input.logContext || "unknown"}).`,
    );
    return null;
  }

  const updated = await Payment.findOneAndUpdate(
    {
      ...selector,
      status: { $in: allowedFrom },
    },
    {
      $set: {
        ...(input.setFields || {}),
        status: input.to,
      },
    },
    { returnDocument: "after" },
  ).lean<LeanPaymentDoc | null>();

  if (!updated) {
    const existing = await Payment.findOne(selector)
      .select("status reservationId orderId")
      .lean<{ status: PaymentStatus; reservationId: string; orderId: string } | null>();

    if (existing && existing.status !== input.to) {
      console.warn(
        `[Payment State WARNING] Ignored disallowed transition ${existing.status} -> ${input.to} for reservation=${existing.reservationId} order=${existing.orderId} (${input.logContext || "transitionPaymentStatus"})`,
      );
    }
    return null;
  }

  return updated;
}
