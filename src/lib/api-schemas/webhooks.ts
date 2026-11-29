import { z } from "zod";

export const RazorpayWebhookHeadersSchema = z.object({
  "x-razorpay-signature": z
    .string()
    .trim()
    .min(1, "Missing x-razorpay-signature header.")
    .max(512),
  "x-razorpay-event-id": z
    .string()
    .trim()
    .min(1, "Missing x-razorpay-event-id header.")
    .max(128),
});

const WebhookEntityNotesSchema = z.record(z.string(), z.string()).optional();

export const RazorpayWebhookPayloadSchema = z
  .object({
    event: z
      .string()
      .trim()
      .min(1, "Webhook payload missing event name.")
      .max(100),
    payload: z
      .object({
        payment: z
          .object({
            entity: z
              .object({
                id: z.string().optional(),
                order_id: z.string().optional(),
                amount: z.number().int().nonnegative().optional(),
                currency: z.string().optional(),
                status: z.string().optional(),
                error_description: z.string().nullable().optional(),
                notes: WebhookEntityNotesSchema,
              })
              .passthrough()
              .optional(),
          })
          .passthrough()
          .optional(),
        order: z
          .object({
            entity: z
              .object({
                id: z.string().optional(),
                receipt: z.string().optional(),
                amount: z.number().int().nonnegative().optional(),
                currency: z.string().optional(),
                status: z.string().optional(),
                notes: WebhookEntityNotesSchema,
              })
              .passthrough()
              .optional(),
          })
          .passthrough()
          .optional(),
        refund: z
          .object({
            entity: z
              .object({
                id: z.string().optional(),
                payment_id: z.string().optional(),
                amount: z.number().int().nonnegative().optional(),
                status: z.string().optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const WebhookAckResponseSchema = z.object({
  received: z.literal(true),
  eventId: z.string().optional(),
  duplicate: z.boolean().optional(),
});
