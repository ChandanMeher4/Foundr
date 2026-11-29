import { invalidateMarketplaceCache } from "../cache";
import { cancelLifecycleJobs, enqueueInvestmentFlow } from "../queue";
import { publishFundingUpdate } from "../redis";
import { recordTrendingEvent } from "../trending";
import AuditLog from "../../models/AuditLog";
import Project from "../../models/Project";
import User from "../../models/User";
import { transitionPaymentStatus } from "./state-machine";
import type { LeanPaymentDoc, LeanProjectWithReservations } from "./types";

export async function completeCommittedFinalize(input: {
  updatedProject: LeanProjectWithReservations;
  payment: LeanPaymentDoc;
  investmentId: string;
  amountRupees: number;
  committedAt: Date;
  effectivePaymentId?: string;
}): Promise<void> {
  const {
    updatedProject,
    payment,
    investmentId,
    amountRupees,
    committedAt,
    effectivePaymentId,
  } = input;
  const projectIdStr = updatedProject._id.toString();
  const userIdStr = payment.userId.toString();

  const becameFunded =
    updatedProject.currentFunding >= updatedProject.totalValuation;

  if (becameFunded && updatedProject.status === "Live") {
    await Project.updateOne(
      {
        _id: projectIdStr,
        status: "Live",
        currentFunding: { $gte: updatedProject.totalValuation },
      },
      { $set: { status: "Funded" } },
    );
    updatedProject.status = "Funded";
    if (process.env.REDIS_URL) {
      await cancelLifecycleJobs(projectIdStr).catch(() => {});
    }
  }

  await transitionPaymentStatus({
    reservationId: payment.reservationId,
    to: "captured",
    ...(effectivePaymentId ? { setFields: { paymentId: effectivePaymentId } } : {}),
    logContext: "finalize_commit",
  });

  await invalidateMarketplaceCache();

  await AuditLog.findOneAndUpdate(
    { investmentId: `paycap_${payment.reservationId}` },
    {
      $setOnInsert: {
        investmentId: `paycap_${payment.reservationId}`,
        eventType: "PAYMENT_CAPTURED",
        projectId: updatedProject._id,
        userId: payment.userId,
        amount: amountRupees,
        idempotencyKey: payment.reservationId,
        ip: "razorpay",
        metadata: {
          reservationId: payment.reservationId,
          orderId: payment.orderId,
          paymentId: effectivePaymentId,
          amountPaise: payment.amountPaise,
          projectTitle: updatedProject.title,
          committedAt: committedAt.toISOString(),
        },
      },
    },
    { upsert: true },
  );

  await recordTrendingEvent({
    type: "invest",
    projectId: projectIdStr,
    viewerKey: userIdStr,
  });

  const percentage = Math.min(
    (updatedProject.currentFunding / updatedProject.totalValuation) * 100,
    100,
  );

  if (process.env.REDIS_URL) {
    try {
      await publishFundingUpdate({
        projectId: projectIdStr,
        currentFunding: updatedProject.currentFunding,
        totalValuation: updatedProject.totalValuation,
        status: updatedProject.status,
        percentage,
      });
    } catch (pubErr) {
      console.error("[Payments SSE Publish Error]:", pubErr);
    }

    try {
      const [investor, devUser] = await Promise.all([
        User.findById(userIdStr).select("name email").lean<{ name?: string; email?: string } | null>(),
        typeof updatedProject.developerName === "object" &&
        updatedProject.developerName !== null &&
        "email" in updatedProject.developerName
          ? Promise.resolve(updatedProject.developerName)
          : User.findById(updatedProject.developerName).select("name email").lean<{ name?: string; email?: string } | null>(),
      ]);

      await enqueueInvestmentFlow({
        investmentId,
        projectId: projectIdStr,
        projectTitle: updatedProject.title,
        investorId: userIdStr,
        investorName: investor?.name || "Investor",
        investorEmail: investor?.email || "",
        developerName: devUser?.name || "Developer",
        developerEmail: devUser?.email,
        amount: amountRupees,
        currentFunding: updatedProject.currentFunding,
        totalValuation: updatedProject.totalValuation,
        becameFunded,
        idempotencyKey: payment.reservationId,
        ip: "razorpay-checkout",
        createdAt: committedAt.toISOString(),
      });
    } catch (queueErr) {
      console.error("[Payments Flow Enqueue Error]:", queueErr);
    }
  }
}
