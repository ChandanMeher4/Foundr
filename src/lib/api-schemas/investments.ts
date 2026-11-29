import { z } from "zod";

const wholeRupeeAmountSchema = z
  .number()
  .finite("Commitment amount must be a finite number.")
  .int("Commitment amount must be a positive whole-rupee integer.")
  .positive("Commitment amount must be a positive whole-rupee integer.")
  .max(1e12, "Commitment amount exceeds maximum supported value.");

export const InvestBodySchema = z.object({
  amount: wholeRupeeAmountSchema,
});

export const InvestResponseSchema = z.object({
  message: z.string(),
  investmentId: z.string(),
  project: z
    .object({
      _id: z.unknown(),
      currentFunding: z.number(),
      totalValuation: z.number(),
      status: z.string(),
    })
    .passthrough(),
});

export const CheckoutBodySchema = z.object({
  amount: wholeRupeeAmountSchema,
});

export const CheckoutResponseSchema = z.object({
  orderId: z.string(),
  amountPaise: z.number().int(),
  currency: z.literal("INR"),
  keyId: z.string(),
  reservationId: z.string(),
  status: z.string().optional(),
  expiresAt: z.string().nullable(),
  requestId: z.string().optional(),
});
