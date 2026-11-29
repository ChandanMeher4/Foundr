import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import dbConnect from "@/lib/db";
import Project from "@/models/Project";
import { requireRole } from "@/lib/auth";
import { invalidateMarketplaceCache } from "@/lib/cache";
import { cancelLifecycleJobs, scheduleExpireListing } from "@/lib/queue";
import { parseJsonBody, parseParams } from "@/lib/validation";
import { IdParamSchema, PatchProjectBodySchema } from "@/lib/api-schemas";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireRole("Admin");
    if (auth.response) return auth.response;

    const parsedParams = await parseParams(params, IdParamSchema);
    if (!parsedParams.ok) return parsedParams.response;
    const { id } = parsedParams.data;

    const parsedBody = await parseJsonBody(request, PatchProjectBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const { status, isVerified } = parsedBody.data;

    const update: Record<string, unknown> = {};
    if (status !== undefined) {
      update.status = status;
      if (status === "Live") {
        update.approvedAt = new Date();
      }
    }
    if (isVerified !== undefined) {
      update.isVerified = isVerified;
    }

    await dbConnect();

    const updatedProject = await Project.findByIdAndUpdate(id, update, {
      returnDocument: "after",
    });

    if (!updatedProject) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    await invalidateMarketplaceCache();

    if (process.env.REDIS_URL && status !== undefined) {
      try {
        if (updatedProject.status === "Live" && updatedProject.approvedAt) {
          await scheduleExpireListing({
            projectId: id,
            approvedAt: new Date(updatedProject.approvedAt).toISOString(),
          });
        } else if (
          updatedProject.status === "Funded" ||
          updatedProject.status === "Rejected" ||
          updatedProject.status === "Expired"
        ) {
          await cancelLifecycleJobs(id);
        }
      } catch (queueErr) {
        console.error("[BullMQ Lifecycle Patch Error]:", queueErr);
      }
    }

    revalidatePath("/");
    revalidatePath(`/projects/${id}`);
    revalidatePath("/admin");
    revalidatePath("/developer");

    return NextResponse.json(updatedProject);
  } catch (error) {
    console.error("Update Error:", error);
    return NextResponse.json(
      { error: "Failed to update project" },
      { status: 500 },
    );
  }
}
