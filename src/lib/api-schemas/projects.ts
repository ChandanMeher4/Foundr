import { z } from "zod";
import {
  CONSTRUCTION_STAGES,
  MARKETPLACE_SORTS,
  PROJECT_CATEGORIES,
  PROJECT_STATUSES,
} from "../domain-constants";

export const GetProjectsQuerySchema = z.object({
  sort: z.enum(MARKETPLACE_SORTS).optional(),
});

export const HttpsImageUrlSchema = z
  .string()
  .trim()
  .max(2048, "Image URL must be at most 2048 characters")
  .url("Image URL must be a valid URL")
  .refine((u) => {
    try {
      return new URL(u).protocol === "https:";
    } catch {
      return false;
    }
  }, "Image URL must use https://");

export const ProjectLocationInputSchema = z.object({
  address: z
    .string()
    .trim()
    .min(1, "Address is required")
    .max(300, "Address must be at most 300 characters"),
  coordinates: z.tuple([
    z
      .number()
      .finite()
      .min(-180, "Longitude must be >= -180")
      .max(180, "Longitude must be <= 180"),
    z
      .number()
      .finite()
      .min(-90, "Latitude must be >= -90")
      .max(90, "Latitude must be <= 90"),
  ]),
});

export const CreateProjectBodySchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Title is required")
      .max(200, "Title must be at most 200 characters"),
    description: z
      .string()
      .trim()
      .min(1, "Description is required")
      .max(5000, "Description must be at most 5000 characters"),
    location: ProjectLocationInputSchema,
    category: z.enum(PROJECT_CATEGORIES),
    constructionStage: z.enum(CONSTRUCTION_STAGES).optional(),
    totalValuation: z
      .number()
      .finite()
      .positive("totalValuation must be greater than 0")
      .max(1e12, "totalValuation exceeds maximum supported value"),
    minInvestment: z
      .number()
      .finite()
      .positive("minInvestment must be greater than 0")
      .max(1e12, "minInvestment exceeds maximum supported value"),
    expectedCompletion: z
      .string()
      .trim()
      .min(1, "expectedCompletion is required")
      .max(64, "expectedCompletion must be at most 64 characters")
      .refine(
        (v) => !Number.isNaN(Date.parse(v)),
        "expectedCompletion must be a valid date",
      ),
    imageUrls: z
      .array(HttpsImageUrlSchema)
      .min(1, "At least one image URL is required")
      .max(10, "At most 10 image URLs are allowed"),
  })
  .refine((data) => data.minInvestment <= data.totalValuation, {
    path: ["minInvestment"],
    message: "minInvestment cannot exceed totalValuation",
  });

export const PatchProjectBodySchema = z
  .object({
    status: z.enum(PROJECT_STATUSES).optional(),
    isVerified: z.boolean().optional(),
  })
  .refine(
    (data) => data.status !== undefined || data.isVerified !== undefined,
    { message: "No valid fields provided for update" },
  );

export const ProjectRecordResponseSchema = z
  .object({
    _id: z.unknown(),
    title: z.string(),
    description: z.string(),
    category: z.enum(PROJECT_CATEGORIES),
    status: z.enum(PROJECT_STATUSES),
    totalValuation: z.number(),
    minInvestment: z.number(),
    currentFunding: z.number(),
  })
  .passthrough();

export const ProjectsListResponseSchema = z.array(ProjectRecordResponseSchema);

export const CreateProjectResponseSchema = z.object({
  message: z.string(),
  project: ProjectRecordResponseSchema,
});
