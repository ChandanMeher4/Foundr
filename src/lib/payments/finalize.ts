import mongoose from "mongoose";
import dbConnect from "../db";
import { sendAppEmail } from "../email";
import { getRazorpayClient } from "../razorpay";
import AuditLog from "../../models/AuditLog";
import Payment from "../../models/Payment";
import Project from "../../models/Project";
import User from "../../models/User";
import {
  collectCaptureIntegrityErrors,
  fetchAuthoritativePaymentState,
  handleCaptureIntegrityFailure,
} from "./capture";
import { completeCommittedFinalize } from "./commit";
import { transitionPaymentStatus } from "./state-machine";
import {
  formatInr,
  type LeanPaymentDoc,
  type LeanProjectWithReservations,
  type ProjectReservationRecord,
} from "./types";

/**
 * Idempotent payment finalizer shared across webhooks, /verify follow-up, and release-check recovery.
 * Verifies capture status & payment integrity directly against Razorpay before committing capacity,
 * or attempts late re-reservation / test refund after expiry.
 */
export async function finalizePayment(input: {
  reservationId?: string;
  orderId?: string;
  paymentId?: string;
  amountPaise?: number;
  currency?: string;
  webhookOrderId?: string;
  expectedProjectId?: string;
  expectedUserId?: string;
  requireOrderPaid?: boolean;
  source?:
    | "verify"
    | "webhook_payment_captured"
    | "webhook_order_paid"
    | "release_check";
}): Promise<{
  status:
    | "finalized"
    | "finalized_late"
    | "already_finalized"
    | "awaiting_capture"
    | "integrity_failed"
    | "refund_initiated"
    | "already_refunding"
    | "payment_not_found";
  investmentId?: string;
  refundId?: string;
  reservationId?: string;
}> {
  await dbConnect();

  const payment = input.reservationId
    ? await Payment.findOne({ reservationId: input.reservationId }).lean<LeanPaymentDoc | null>()
    : input.orderId
      ? await Payment.findOne({ orderId: input.orderId }).lean<LeanPaymentDoc | null>()
      : null;

  if (!payment) {
    return { status: "payment_not_found" };
  }

  const reservationId = payment.reservationId;
  const effectivePaymentId = input.paymentId || payment.paymentId;
  const amountRupees = Math.round(payment.amountPaise / 100);
  const projectIdStr = payment.projectId.toString();

  // Check if already committed previously (idempotent second run)
  const existingCommitted = await Project.findOne({
    _id: payment.projectId,
    investors: {
      $elemMatch: {
        userId: payment.userId,
        idempotencyKey: reservationId,
      },
    },
  })
    .select("status currentFunding totalValuation")
    .lean<LeanProjectWithReservations | null>();

  if (existingCommitted) {
    if (payment.status !== "captured") {
      await transitionPaymentStatus({
        reservationId,
        to: "captured",
        ...(effectivePaymentId ? { setFields: { paymentId: effectivePaymentId } } : {}),
        logContext: "already_finalized_recovery",
      });
    }
    if (
      existingCommitted.status === "Live" &&
      existingCommitted.currentFunding >= existingCommitted.totalValuation
    ) {
      await Project.updateOne(
        { _id: projectIdStr, status: "Live" },
        { $set: { status: "Funded" } },
      );
    }
    return { status: "already_finalized", reservationId };
  }

  if (
    payment.status === "failed" &&
    payment.lastError?.startsWith("INTEGRITY:") &&
    payment.refundId &&
    !payment.refundId.startsWith("claiming_")
  ) {
    return {
      status: "integrity_failed",
      refundId: payment.refundId,
      reservationId,
    };
  }

  if (payment.status === "refunded" || payment.status === "refund_pending") {
    if (payment.refundId) {
      return {
        status: "already_refunding",
        refundId: payment.refundId,
        reservationId,
      };
    }
  }

  const { client } = getRazorpayClient();
  const [{ fetchedOrder, fetchedPayment }, projectMeta, userExists] =
    await Promise.all([
      fetchAuthoritativePaymentState({
        client,
        payment,
        effectivePaymentId,
        requireOrderPaid: input.requireOrderPaid,
      }),
      Project.findById(payment.projectId)
        .select("_id reservations")
        .lean<{
          _id: mongoose.Types.ObjectId;
          reservations?: ProjectReservationRecord[];
        } | null>(),
      User.exists({ _id: payment.userId }).then(Boolean),
    ]);

  const integrityErrors = collectCaptureIntegrityErrors({
    payment,
    fetchedPayment,
    webhookOrderId: input.webhookOrderId,
    webhookCurrency: input.currency,
    webhookAmountPaise: input.amountPaise,
    expectedProjectId: input.expectedProjectId,
    expectedUserId: input.expectedUserId,
    projectDoc: projectMeta,
    userExists,
  });

  if (integrityErrors.length > 0) {
    const matchedRes = projectMeta?.reservations?.find(
      (r) => r.reservationId === reservationId,
    );
    return handleCaptureIntegrityFailure({
      client,
      payment,
      fetchedPayment,
      effectivePaymentId,
      reasons: integrityErrors,
      webhookOrderId: input.webhookOrderId,
      webhookAmountPaise: input.amountPaise,
      webhookCurrency: input.currency,
      source: input.source,
      reservationBelongsToUser: Boolean(
        matchedRes && matchedRes.userId.toString() === payment.userId.toString(),
      ),
    });
  }

  // Capture verification: NEVER commit unless Razorpay confirms captured (and paid order for order.paid)
  const orderSatisfied = !input.requireOrderPaid || fetchedOrder?.status === "paid";
  const paymentCaptured = fetchedPayment?.status === "captured";

  if (!orderSatisfied || !paymentCaptured) {
    if (fetchedPayment?.status === "authorized" && payment.status === "created") {
      await transitionPaymentStatus({
        reservationId,
        to: "authorized",
        setFields: { paymentId: fetchedPayment.id },
        logContext: "finalize_awaiting_capture",
      });
    }
    return { status: "awaiting_capture", reservationId };
  }

  const verifiedPaymentId = fetchedPayment.id || effectivePaymentId;

  const investmentObjectId = new mongoose.Types.ObjectId();
  const investmentId = investmentObjectId.toString();
  const committedAt = new Date();

  // 1. Primary path: consume pending reservation atomically
  const primaryProject = await Project.findOneAndUpdate(
    {
      _id: payment.projectId,
      "reservations.reservationId": reservationId,
      investors: {
        $not: {
          $elemMatch: {
            userId: payment.userId,
            idempotencyKey: reservationId,
          },
        },
      },
    },
    {
      $pull: { reservations: { reservationId } },
      $inc: {
        reservedFunding: -amountRupees,
        currentFunding: amountRupees,
      },
      $push: {
        investors: {
          _id: investmentObjectId,
          userId: payment.userId,
          amount: amountRupees,
          date: committedAt,
          idempotencyKey: reservationId,
        },
      },
    },
    { returnDocument: "after" },
  )
    .populate("developerName", "name email")
    .lean<LeanProjectWithReservations | null>();

  if (primaryProject) {
    await completeCommittedFinalize({
      updatedProject: primaryProject,
      payment,
      investmentId,
      amountRupees,
      committedAt,
      effectivePaymentId: verifiedPaymentId,
    });
    return { status: "finalized", investmentId, reservationId };
  }

  // Re-check concurrent finalize winner before entering late-payment fallback
  const raceWinner = await Project.findOne({
    _id: payment.projectId,
    investors: {
      $elemMatch: {
        userId: payment.userId,
        idempotencyKey: reservationId,
      },
    },
  })
    .select("_id")
    .lean();

  if (raceWinner) {
    await transitionPaymentStatus({
      reservationId,
      to: "captured",
      ...(verifiedPaymentId ? { setFields: { paymentId: verifiedPaymentId } } : {}),
      logContext: "concurrent_finalize_winner",
    });
    return { status: "already_finalized", reservationId };
  }

  // 2. Late payment path: reservation expired and was released. Try one fresh atomic commit.
  const lateCommitProject = await Project.findOneAndUpdate(
    {
      _id: payment.projectId,
      status: "Live",
      $expr: {
        $lte: [
          {
            $add: [
              { $ifNull: ["$currentFunding", 0] },
              { $ifNull: ["$reservedFunding", 0] },
              amountRupees,
            ],
          },
          "$totalValuation",
        ],
      },
      investors: {
        $not: {
          $elemMatch: {
            userId: payment.userId,
            idempotencyKey: reservationId,
          },
        },
      },
    },
    {
      $inc: { currentFunding: amountRupees },
      $push: {
        investors: {
          _id: investmentObjectId,
          userId: payment.userId,
          amount: amountRupees,
          date: committedAt,
          idempotencyKey: reservationId,
        },
      },
    },
    { returnDocument: "after" },
  )
    .populate("developerName", "name email")
    .lean<LeanProjectWithReservations | null>();

  if (lateCommitProject) {
    await completeCommittedFinalize({
      updatedProject: lateCommitProject,
      payment,
      investmentId,
      amountRupees,
      committedAt,
      effectivePaymentId: verifiedPaymentId,
    });
    return { status: "finalized_late", investmentId, reservationId };
  }

  // 3. Capacity is gone or project is no longer Live (including Expired) -> Refund test payment
  if (
    payment.status === "created" ||
    payment.status === "authorized" ||
    payment.status === "failed"
  ) {
    await transitionPaymentStatus({
      reservationId,
      to: "expired",
      ...(verifiedPaymentId ? { setFields: { paymentId: verifiedPaymentId } } : {}),
      logContext: "late_payment_before_refund",
    });
  }

  const latestPayment = await Payment.findOne({ reservationId }).lean<LeanPaymentDoc | null>();
  if (latestPayment?.refundId || latestPayment?.status === "refunded") {
    return {
      status: "already_refunding",
      refundId: latestPayment.refundId,
      reservationId,
    };
  }

  if (latestPayment?.status === "expired" || latestPayment?.status === "captured") {
    await transitionPaymentStatus({
      reservationId,
      to: "refund_pending",
      ...(verifiedPaymentId ? { setFields: { paymentId: verifiedPaymentId } } : {}),
      logContext: "late_payment_refund_start",
    });
  }

  const targetRefundPaymentId = verifiedPaymentId;
  if (!targetRefundPaymentId) {
    throw new Error(
      `Cannot initiate refund for reservation ${reservationId}: missing Razorpay paymentId.`,
    );
  }

  const refundResult = await client.payments.refund(targetRefundPaymentId, {
    amount: payment.amountPaise,
    notes: {
      reservationId,
      projectId: projectIdStr,
      reason: "late_payment_capacity_unavailable",
    },
  });

  await Payment.updateOne(
    { reservationId },
    {
      $set: {
        paymentId: targetRefundPaymentId,
        refundId: refundResult.id,
      },
    },
  );

  const [investor, proj] = await Promise.all([
    User.findById(payment.userId).select("name email").lean<{ name?: string; email?: string } | null>(),
    Project.findById(projectIdStr).select("title status").lean<{ title?: string; status?: string } | null>(),
  ]);

  if (investor?.email) {
    try {
      await sendAppEmail({
        to: investor.email,
        subject: `Test Refund Initiated: ${proj?.title || "Listing"}`,
        html: `
          <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
            <h2>Test-Mode Refund Initiated</h2>
            <p>Hello ${investor.name || "Investor"},</p>
            <p>Your payment for <strong>${proj?.title || "this opportunity"}</strong> arrived after your temporary reservation expired and capacity was no longer available.</p>
            <p>We initiated a simulated test-mode refund of <strong>${formatInr(amountRupees)}</strong> (Refund ID: <code>${refundResult.id}</code>).</p>
          </div>
        `,
      });
    } catch (emailErr) {
      console.error("[Late Payment Refund Email Error]:", emailErr);
    }
  }

  await AuditLog.findOneAndUpdate(
    { investmentId: `payref_${reservationId}` },
    {
      $setOnInsert: {
        investmentId: `payref_${reservationId}`,
        eventType: "PAYMENT_REFUNDED",
        projectId: payment.projectId,
        userId: payment.userId,
        amount: amountRupees,
        idempotencyKey: reservationId,
        ip: "razorpay",
        metadata: {
          reason: "late_payment_capacity_unavailable",
          projectStatus: proj?.status,
          orderId: payment.orderId,
          paymentId: targetRefundPaymentId,
          refundId: refundResult.id,
        },
      },
    },
    { upsert: true },
  );

  return {
    status: "refund_initiated",
    refundId: refundResult.id,
    reservationId,
  };
}
