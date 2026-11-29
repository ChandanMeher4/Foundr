import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import { requireRole } from "@/lib/auth";
import { getUserStarredIds } from "@/lib/stars";
import { recordTrendingEvent } from "@/lib/trending";
import { parseJsonBody } from "@/lib/validation";
import { StarToggleBodySchema } from "@/lib/api-schemas";
import type mongoose from "mongoose";

export async function GET() {
  try {
    const auth = await requireRole();
    if (auth.response) return auth.response;

    const starredIds = await getUserStarredIds(auth.session.id);
    if (starredIds === null) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    return NextResponse.json({ starredIds });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    console.error("Starred Fetch Error:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireRole();
    if (auth.response) return auth.response;

    const parsedBody = await parseJsonBody(req, StarToggleBodySchema);
    if (!parsedBody.ok) return parsedBody.response;

    const { projectId } = parsedBody.data;

    await dbConnect();
    const user = await User.findById(auth.session.id);

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const isAlreadyStarred = user.starredProjects.some(
      (id: mongoose.Types.ObjectId) => id.toString() === projectId,
    );

    if (isAlreadyStarred) {
      user.starredProjects.pull(projectId);
    } else {
      user.starredProjects.push(projectId);
    }

    await user.save();

    if (!isAlreadyStarred) {
      await recordTrendingEvent({
        type: "star",
        projectId,
        viewerKey: auth.session.id,
      });
    }

    return NextResponse.json({
      isStarred: !isAlreadyStarred,
      message: !isAlreadyStarred ? "Added to Profile" : "Removed from Profile",
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    console.error("Starring Error:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
