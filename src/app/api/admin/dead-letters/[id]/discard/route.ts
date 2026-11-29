import { NextResponse } from "next/server";
import type mongoose from "mongoose";
import dbConnect from "@/lib/db";
import DeadLetter from "@/models/DeadLetter";
import { requireRole } from "@/lib/auth";
import { parseParams } from "@/lib/validation";
import { IdParamSchema } from "@/lib/api-schemas";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireRole("Admin");
    if (auth.response) return auth.response;

    const parsedParams = await parseParams(params, IdParamSchema);
    if (!parsedParams.ok) return parsedParams.response;

    const { id } = parsedParams.data;

    await dbConnect();

    const discarded = await DeadLetter.findOneAndUpdate(
      { _id: id, status: "open" },
      { $set: { status: "discarded" } },
      { returnDocument: "after" },
    ).lean<{ _id: mongoose.Types.ObjectId; status: string } | null>();

    if (!discarded) {
      const existing = await DeadLetter.findById(id)
        .select("status")
        .lean<{ status: string } | null>();
      if (!existing) {
        return NextResponse.json(
          { error: "Dead letter not found." },
          { status: 404 },
        );
      }
      return NextResponse.json(
        {
          error: `Dead letter cannot be discarded (current status: ${existing.status}).`,
        },
        { status: 409 },
      );
    }

    return NextResponse.json({ discarded: true, id });
  } catch (error) {
    console.error("Dead Letter Discard Error:", error);
    return NextResponse.json(
      { error: "Failed to discard dead letter." },
      { status: 500 },
    );
  }
}
