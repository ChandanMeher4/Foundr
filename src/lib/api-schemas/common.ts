import { z } from "zod";
import { idempotencyKeySchema, objectIdSchema } from "../validation";

export const ErrorDetailSchema = z.object({
  path: z.string(),
  message: z.string(),
});

export const ErrorResponseSchema = z.object({
  error: z.string(),
  details: z.array(ErrorDetailSchema).optional(),
  retryAfterSeconds: z.number().optional(),
});

export const MessageResponseSchema = z.object({
  message: z.string(),
});

export const EmptyQuerySchema = z.object({});

export const EmptyParamsSchema = z.object({});

export const IdParamSchema = z.object({
  id: objectIdSchema,
});

export const ReservationIdParamSchema = z.object({
  reservationId: objectIdSchema,
});

export const RequiredIdempotencyHeaderSchema = z.object({
  "idempotency-key": idempotencyKeySchema,
});

export const OptionalIdempotencyHeaderSchema = z.object({
  "idempotency-key": idempotencyKeySchema.optional(),
});
