import { z } from "zod";
import { objectIdSchema } from "../validation";

export const AiAnalyzeBodySchema = z.object({
  projectId: objectIdSchema,
});

export const AiAnalyzeResponseSchema = z.object({
  analysis: z.string(),
});
