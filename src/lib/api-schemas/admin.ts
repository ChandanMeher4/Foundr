import { z } from "zod";
import { DEAD_LETTER_STATUSES } from "../domain-constants";

export const AdminDeleteProjectResponseSchema = z.object({
  message: z.string(),
  id: z.string(),
});

export const AdminStatsResponseSchema = z.object({
  stats: z
    .object({
      liveListings: z.number(),
      fundedListings: z.number(),
      totalCommitted: z.number(),
      investorCount: z.number(),
      newUsersLast7Days: z.number(),
      computedAt: z.unknown(),
    })
    .passthrough()
    .nullable(),
});

export const AdminDeadLettersListResponseSchema = z.object({
  deadLetters: z.array(
    z
      .object({
        _id: z.unknown(),
        queue: z.string(),
        jobName: z.string(),
        jobId: z.string(),
        error: z.string(),
        status: z.enum(DEAD_LETTER_STATUSES),
        failedAt: z.unknown(),
      })
      .passthrough(),
  ),
});

export const AdminDeadLetterReplayResponseSchema = z.object({
  replayed: z.literal(true),
  id: z.string(),
  replayJobId: z.string(),
});

export const AdminDeadLetterDiscardResponseSchema = z.object({
  discarded: z.literal(true),
  id: z.string(),
});

export const AdminRevokeSessionsResponseSchema = z.object({
  message: z.string(),
  userId: z.string(),
  tokensValidAfter: z.number(),
});
