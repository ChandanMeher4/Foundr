import AuditLog from "../../models/AuditLog";
import Payment from "../../models/Payment";
import type {
  RazorpayClientLike,
  RazorpayOrderSummary,
  RazorpayPaymentEntity,
} from "../razorpay";
import { removeProjectReservationAtomic } from "./reservations";
import { transitionPaymentStatus } from "./state-machine";
import type { CaptureIntegrityCheckInput, LeanPaymentDoc } from "./types";

export function collectCaptureIntegrityErrors(
  ctx: CaptureIntegrityCheckInput,
): string[] {
  const errors: string[] = [];
  const { payment, fetchedPayment, projectDoc, userExists } = ctx;

  if (!Number.isSafeInteger(payment.amountPaise) || payment.amountPaise < 100) {
    errors.push(`Invalid stored Payment.amountPaise (${String(payment.amountPaise)})`);
  }
  if (!projectDoc) {
    errors.push(`Project ${payment.projectId.toString()} does not exist`);
  }
  if (!userExists) {
    errors.push(`User ${payment.userId.toString()} does not exist`);
  }
  if (
    ctx.expectedProjectId &&
    ctx.expectedProjectId !== payment.projectId.toString()
  ) {
    errors.push(
      `Project mismatch: expected ${payment.projectId.toString()}, got ${ctx.expectedProjectId}`,
    );
  }
  if (ctx.expectedUserId && ctx.expectedUserId !== payment.userId.toString()) {
    errors.push(
      `User mismatch: expected ${payment.userId.toString()}, got ${ctx.expectedUserId}`,
    );
  }

  const matchedRes = projectDoc?.reservations?.find(
    (r) => r.reservationId === payment.reservationId,
  );
  if (matchedRes) {
    if (matchedRes.userId.toString() !== payment.userId.toString()) {
      errors.push(
        `Reservation user mismatch: reservation=${matchedRes.userId.toString()}, payment=${payment.userId.toString()}`,
      );
    }
    if (
      !Number.isSafeInteger(matchedRes.amount) ||
      matchedRes.amount * 100 !== payment.amountPaise
    ) {
      errors.push(
        `Reservation amount mismatch: reservationPaise=${matchedRes.amount * 100}, paymentPaise=${payment.amountPaise}`,
      );
    }
  }

  if (ctx.webhookOrderId && ctx.webhookOrderId !== payment.orderId) {
    errors.push(
      `Webhook order_id mismatch: expected ${payment.orderId}, got ${ctx.webhookOrderId}`,
    );
  }
  if (
    ctx.webhookCurrency !== undefined &&
    ctx.webhookCurrency.trim().toUpperCase() !== "INR"
  ) {
    errors.push(
      `Webhook currency mismatch: expected INR, got ${ctx.webhookCurrency}`,
    );
  }
  if (
    ctx.webhookAmountPaise !== undefined &&
    (!Number.isSafeInteger(ctx.webhookAmountPaise) ||
      ctx.webhookAmountPaise !== payment.amountPaise)
  ) {
    errors.push(
      `Webhook amount mismatch: expected ${payment.amountPaise}, got ${String(ctx.webhookAmountPaise)}`,
    );
  }

  if (fetchedPayment) {
    if (fetchedPayment.order_id !== payment.orderId) {
      errors.push(
        `Razorpay payment.order_id mismatch: expected ${payment.orderId}, got ${fetchedPayment.order_id}`,
      );
    }
    if ((fetchedPayment.currency || "").trim().toUpperCase() !== "INR") {
      errors.push(
        `Razorpay payment.currency mismatch: expected INR, got ${String(fetchedPayment.currency || "")}`,
      );
    }
    if (
      !Number.isSafeInteger(fetchedPayment.amount) ||
      fetchedPayment.amount !== payment.amountPaise
    ) {
      errors.push(
        `Razorpay payment.amount mismatch: expected ${payment.amountPaise}, got ${String(fetchedPayment.amount)}`,
      );
    }
  }

  return errors;
}

export async function fetchAuthoritativePaymentState(input: {
  client: RazorpayClientLike;
  payment: LeanPaymentDoc;
  effectivePaymentId?: string;
  requireOrderPaid?: boolean;
}): Promise<{
  fetchedOrder: RazorpayOrderSummary | null;
  fetchedPayment: RazorpayPaymentEntity | null;
}> {
  const { client, payment, effectivePaymentId, requireOrderPaid } = input;
  let fetchedOrder: RazorpayOrderSummary | null = null;
  let fetchedPayment: RazorpayPaymentEntity | null = null;

  if (requireOrderPaid) {
    fetchedOrder = await client.orders.fetch(payment.orderId);
    const orderPayments = await client.orders.fetchPayments(payment.orderId);
    const items = orderPayments.items || [];
    const chosenItem =
      (effectivePaymentId
        ? items.find(
            (i) => i.id === effectivePaymentId && i.status === "captured",
          )
        : undefined) ||
      items.find((i) => i.status === "captured") ||
      (effectivePaymentId
        ? items.find((i) => i.id === effectivePaymentId)
        : undefined) ||
      items[0];

    if (chosenItem?.id) {
      fetchedPayment = await client.payments.fetch(chosenItem.id).catch(() => ({
        id: chosenItem.id,
        order_id: chosenItem.order_id || payment.orderId,
        status: chosenItem.status,
        amount: chosenItem.amount,
        currency: chosenItem.currency,
      }));
    } else if (effectivePaymentId) {
      fetchedPayment = await client.payments.fetch(effectivePaymentId);
    }

    return { fetchedOrder, fetchedPayment };
  }

  if (effectivePaymentId) {
    fetchedPayment = await client.payments.fetch(effectivePaymentId);
    return { fetchedOrder, fetchedPayment };
  }

  const orderPayments = await client.orders.fetchPayments(payment.orderId);
  const items = orderPayments.items || [];
  const chosenItem =
    items.find((i) => i.status === "captured") ||
    items.find((i) => i.status === "authorized") ||
    items[0];
  if (chosenItem?.id) {
    fetchedPayment = await client.payments.fetch(chosenItem.id).catch(() => ({
      id: chosenItem.id,
      order_id: chosenItem.order_id || payment.orderId,
      status: chosenItem.status,
      amount: chosenItem.amount,
      currency: chosenItem.currency,
    }));
  }

  return { fetchedOrder, fetchedPayment };
}

export async function handleCaptureIntegrityFailure(input: {
  client: RazorpayClientLike;
  payment: LeanPaymentDoc;
  fetchedPayment: RazorpayPaymentEntity | null;
  effectivePaymentId?: string;
  reasons: string[];
  webhookOrderId?: string;
  webhookAmountPaise?: number;
  webhookCurrency?: string;
  source?: string;
  reservationBelongsToUser: boolean;
}): Promise<{
  status: "integrity_failed";
  refundId?: string;
  reservationId: string;
}> {
  const { payment, fetchedPayment, reasons, client } = input;
  const reservationId = payment.reservationId;
  const projectIdStr = payment.projectId.toString();
  const targetPaymentId = fetchedPayment?.id || input.effectivePaymentId;
  const lastError = `INTEGRITY: ${reasons.join("; ")}`.slice(0, 500);

  console.error(
    `[Payment INTEGRITY] Refusing commit for reservation=${reservationId} order=${payment.orderId}: ${reasons.join("; ")}`,
  );

  let refundId =
    payment.refundId && !payment.refundId.startsWith("claiming_")
      ? payment.refundId
      : undefined;

  if (fetchedPayment?.status === "captured" && targetPaymentId && !refundId) {
    const claimed = await Payment.findOneAndUpdate(
      {
        reservationId,
        $or: [
          { refundId: { $exists: false } },
          { refundId: null },
          { refundId: "" },
        ],
      },
      {
        $set: {
          status: "failed",
          lastError,
          paymentId: targetPaymentId,
          refundId: `claiming_${Date.now()}`,
        },
      },
      { returnDocument: "before" },
    );

    if (claimed) {
      try {
        const refundRes = await client.payments.refund(targetPaymentId, {
          ...(Number.isSafeInteger(fetchedPayment.amount) &&
          fetchedPayment.amount > 0
            ? { amount: fetchedPayment.amount }
            : {}),
          notes: {
            reservationId,
            projectId: projectIdStr,
            reason: "payment_integrity_mismatch",
          },
        });
        refundId = refundRes.id;
        await Payment.updateOne(
          { reservationId },
          {
            $set: {
              status: "failed",
              lastError,
              paymentId: targetPaymentId,
              refundId,
            },
          },
        );
      } catch (refundErr) {
        await Payment.updateOne(
          { reservationId, refundId: /^claiming_/ },
          { $unset: { refundId: "" } },
        );
        throw refundErr;
      }
    } else {
      const latest = await Payment.findOne({ reservationId })
        .select("refundId")
        .lean<{ refundId?: string } | null>();
      if (latest?.refundId && !latest.refundId.startsWith("claiming_")) {
        refundId = latest.refundId;
      }
    }
  } else {
    const transitioned = await transitionPaymentStatus({
      reservationId,
      to: "failed",
      setFields: {
        lastError,
        ...(targetPaymentId ? { paymentId: targetPaymentId } : {}),
      },
      logContext: "integrity_failure",
    });
    if (!transitioned) {
      await Payment.updateOne(
        { reservationId },
        {
          $set: {
            status: "failed",
            lastError,
            ...(targetPaymentId ? { paymentId: targetPaymentId } : {}),
          },
        },
      );
    }
  }

  if (input.reservationBelongsToUser) {
    await removeProjectReservationAtomic(projectIdStr, reservationId).catch(
      () => {},
    );
  }

  await AuditLog.findOneAndUpdate(
    { investmentId: `payint_${reservationId}` },
    {
      $setOnInsert: {
        investmentId: `payint_${reservationId}`,
        eventType: "PAYMENT_INTEGRITY_FAILED",
        projectId: payment.projectId,
        userId: payment.userId,
        amount: Number.isSafeInteger(payment.amountPaise)
          ? Math.round(payment.amountPaise / 100)
          : 0,
        idempotencyKey: reservationId,
        ip: "razorpay",
        metadata: {
          reasons,
          source: input.source,
          expectedOrderId: payment.orderId,
          actualOrderId: fetchedPayment?.order_id || input.webhookOrderId,
          expectedAmountPaise: payment.amountPaise,
          actualAmountPaise: fetchedPayment?.amount ?? input.webhookAmountPaise,
          expectedCurrency: "INR",
          actualCurrency: fetchedPayment?.currency || input.webhookCurrency,
          fetchedStatus: fetchedPayment?.status,
          paymentId: targetPaymentId,
          refundId,
        },
      },
    },
    { upsert: true },
  );

  return { status: "integrity_failed", refundId, reservationId };
}
