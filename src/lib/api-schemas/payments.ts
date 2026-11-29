import { z } from "zod";
import { PAYMENT_STATUSES } from "../domain-constants";

export const VerifyPaymentBodySchema = z.object({
  orderId: z
    .string()
    .trim()
    .min(1, "orderId is required")
    .max(128, "orderId must be at most 128 characters"),
  paymentId: z
    .string()
    .trim()
    .min(1, "paymentId is required")
    .max(128, "paymentId must be at most 128 characters"),
  signature: z
    .string()
    .trim()
    .min(1, "signature is required")
    .max(256, "signature must be at most 256 characters"),
});

export const VerifyPaymentResponseSchema = z.object({
  verified: z.literal(true),
  reservationId: z.string(),
  status: z.enum(PAYMENT_STATUSES),
});

export const PaymentStatusResponseSchema = z.object({
  reservationId: z.string(),
  orderId: z.string(),
  paymentId: z.string().optional(),
  projectId: z.string(),
  amountPaise: z.number().int(),
  currency: z.string(),
  status: z.enum(PAYMENT_STATUSES),
  refundId: z.string().optional(),
  lastError: z.string().optional(),
  expiresAt: z.string().nullable(),
});
