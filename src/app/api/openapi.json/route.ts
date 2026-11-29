import { NextResponse } from "next/server";
import { buildOpenApiDocument } from "@/lib/openapi";

export async function GET(req?: Request) {
  let serverOrigin: string | undefined;
  if (req?.url) {
    try {
      serverOrigin = new URL(req.url).origin;
    } catch {
      serverOrigin = undefined;
    }
  }

  const document = buildOpenApiDocument({ serverOrigin });
  return NextResponse.json(document, {
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=300",
    },
  });
}
