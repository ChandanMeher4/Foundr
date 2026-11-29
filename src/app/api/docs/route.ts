import { NextResponse } from "next/server";

export const SCALAR_CDN_VERSION = "1.85.0";
export const SCALAR_CDN_URL = `https://cdn.jsdelivr.net/npm/@scalar/api-reference@${SCALAR_CDN_VERSION}/dist/browser/standalone.js`;
export const SCALAR_CDN_SRI =
  "sha384-AFQZ3EtrUL5WZ6bmH4IJDGTnipFpTk1ot4TwMFuHfnV6KGSF31Q2aXGNuyhu0nNZ";

const DOCS_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="referrer" content="no-referrer" />
    <title>Foundr API Reference</title>
  </head>
  <body>
    <script
      id="api-reference"
      data-url="/api/openapi.json"
      data-configuration='{"theme":"default","withDefaultFonts":true,"hideClientButton":true}'
    ></script>
    <script src="${SCALAR_CDN_URL}" integrity="${SCALAR_CDN_SRI}" crossorigin="anonymous"></script>
  </body>
</html>
`;

export async function GET() {
  return new NextResponse(DOCS_HTML, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
