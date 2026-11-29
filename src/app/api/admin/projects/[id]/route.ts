import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import dbConnect from "@/lib/db";
import Project from "@/models/Project";
import { requireRole } from "@/lib/auth";
import { invalidateMarketplaceCache } from "@/lib/cache";
import { cancelLifecycleJobs } from "@/lib/queue";
import { parseParams } from "@/lib/validation";
import { IdParamSchema } from "@/lib/api-schemas";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireRole("Admin");
    if (auth.response) return auth.response;

    const parsedParams = await parseParams(params, IdParamSchema);
    if (!parsedParams.ok) return parsedParams.response;

    const { id } = parsedParams.data;

    await dbConnect();

    const deletedProject = await Project.findByIdAndDelete(id);
    if (!deletedProject) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    await invalidateMarketplaceCache();

    if (process.env.REDIS_URL) {
      try {
        await cancelLifecycleJobs(id);
      } catch (queueErr) {
        console.error("[BullMQ Lifecycle Delete Cancel Error]:", queueErr);
      }
    }

    revalidatePath("/");
    revalidatePath(`/projects/${id}`);
    revalidatePath("/admin");
    revalidatePath("/developer");

    return NextResponse.json(
      { message: "Project deleted successfully", id },
      { status: 200 },
    );
  } catch (error) {
    console.error("Delete Error:", error);
    return NextResponse.json(
      { error: "Failed to delete project" },
      { status: 500 },
    );
  }
}
