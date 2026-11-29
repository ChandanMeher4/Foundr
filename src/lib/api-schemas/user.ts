import { z } from "zod";
import { objectIdSchema } from "../validation";

export const PatchProfileBodySchema = z.object({
  city: z
    .string()
    .trim()
    .min(1, "City is required")
    .max(200, "City must be at most 200 characters"),
});

export const UserProfileGetResponseSchema = z.object({
  user: z.object({ _id: z.unknown(), email: z.string(), role: z.string() }).passthrough(),
  payments: z.array(z.object({ _id: z.unknown(), orderId: z.string(), status: z.string() }).passthrough()),
});

export const UserProfilePatchResponseSchema = z.object({
  message: z.string(),
  user: z.object({ _id: z.unknown(), city: z.string() }).passthrough().nullable(),
});

export const StarGetResponseSchema = z.object({
  starredIds: z.array(z.string()),
});

export const StarToggleBodySchema = z.object({
  projectId: objectIdSchema,
});

export const StarToggleResponseSchema = z.object({
  isStarred: z.boolean(),
  message: z.string(),
});
