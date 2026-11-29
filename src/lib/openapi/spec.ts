import { z } from "zod";
import pkg from "../../../package.json";
import { ErrorResponseSchema } from "../api-schemas";
import { API_ROUTE_REGISTRY, type RouteContract } from "./registry";

type JsonSchemaObject = Record<string, unknown>;

function stripSchemaDialect(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(stripSchemaDialect);
  }
  if (node && typeof node === "object") {
    const out: JsonSchemaObject = {};
    for (const [k, v] of Object.entries(node as JsonSchemaObject)) {
      if (k === "$schema") continue;
      out[k] = stripSchemaDialect(v);
    }
    return out;
  }
  return node;
}

export function zodToOpenApiSchema(schema: z.ZodTypeAny): JsonSchemaObject {
  const raw = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    unrepresentable: "any",
  });
  return stripSchemaDialect(raw) as JsonSchemaObject;
}

const ERROR_DESCRIPTIONS: Record<number, string> = {
  400: "Validation failed or malformed request input.",
  401: "Authentication required or session revoked/invalid.",
  403: "Authenticated caller lacks required role or resource ownership.",
  404: "Target resource not found or feature disabled.",
  409: "Conflict (capacity held, concurrent replay, or endpoint mode conflict).",
  422: "Idempotency-Key reused with mismatched amount or project.",
  429: "Rate limit exceeded (see Retry-After header).",
  500: "Unexpected internal server error.",
  502: "Upstream payment gateway or queue enqueue failure.",
  503: "Payment test gateway misconfigured (requires rzp_test_*) or Redis OTP unavailable.",
};

function buildParameters(contract: RouteContract): JsonSchemaObject[] {
  const params: JsonSchemaObject[] = [];

  if (contract.paramsSchema) {
    const json = zodToOpenApiSchema(contract.paramsSchema);
    const props = (json.properties || {}) as Record<string, JsonSchemaObject>;
    const requiredList = Array.isArray(json.required)
      ? (json.required as string[])
      : [];
    for (const [name, schema] of Object.entries(props)) {
      params.push({
        name,
        in: "path",
        required: requiredList.includes(name) || true,
        schema,
      });
    }
  }

  if (contract.querySchema) {
    const json = zodToOpenApiSchema(contract.querySchema);
    const props = (json.properties || {}) as Record<string, JsonSchemaObject>;
    const requiredList = Array.isArray(json.required)
      ? (json.required as string[])
      : [];
    for (const [name, schema] of Object.entries(props)) {
      params.push({
        name,
        in: "query",
        required: requiredList.includes(name),
        schema,
      });
    }
  }

  if (contract.headers) {
    for (const hdr of contract.headers) {
      params.push({
        name: hdr.name,
        in: "header",
        required: hdr.required,
        description: hdr.description,
        schema: zodToOpenApiSchema(hdr.schema),
      });
    }
  }

  return params;
}

export function buildOpenApiDocument(options?: {
  serverOrigin?: string;
}): Record<string, unknown> {
  const serverOrigin = (
    options?.serverOrigin || "https://foundr-gamma.vercel.app"
  ).replace(/\/+$/, "");

  const paths: Record<string, Record<string, unknown>> = {};

  for (const contract of API_ROUTE_REGISTRY) {
    const pathKey = contract.path;
    const methodKey = contract.method.toLowerCase();
    paths[pathKey] ??= {};

    const parameters = buildParameters(contract);
    const roleNote =
      contract.auth === "role" && contract.roles?.length
        ? `Required role(s): ${contract.roles.join(", ")}.`
        : contract.auth === "authenticated"
          ? "Requires any authenticated session cookie."
          : contract.auth === "webhook_hmac"
            ? "Secured by Razorpay raw-body HMAC-SHA256 webhook signature."
            : "Public endpoint.";

    const security =
      contract.auth === "authenticated" || contract.auth === "role"
        ? [{ cookieAuth: [] }]
        : contract.auth === "webhook_hmac"
          ? [{ razorpayWebhookSignature: [] }]
          : [];

    const responses: Record<string, unknown> = {};
    const successEntry: Record<string, unknown> = {
      description: contract.successDescription,
    };
    if (contract.successSchema && contract.successStatus !== 204 && contract.successStatus !== 302) {
      successEntry.content = {
        "application/json": {
          schema: zodToOpenApiSchema(contract.successSchema),
        },
      };
    }
    if (contract.responseHeaders) {
      const headersObj: Record<string, unknown> = {};
      for (const [hdrName, meta] of Object.entries(contract.responseHeaders)) {
        headersObj[hdrName] = {
          description: meta.description,
          schema: { type: meta.type },
        };
      }
      successEntry.headers = headersObj;
    }
    responses[String(contract.successStatus)] = successEntry;

    for (const statusCode of contract.errorStatuses) {
      responses[String(statusCode)] = {
        description: ERROR_DESCRIPTIONS[statusCode] || `HTTP ${statusCode} error.`,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ErrorResponse" },
          },
        },
      };
    }

    const operation: Record<string, unknown> = {
      tags: [contract.tag],
      operationId: contract.operationId,
      summary: contract.summary,
      description: `${contract.description} (${roleNote})`,
      security,
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(contract.bodySchema
        ? {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: zodToOpenApiSchema(contract.bodySchema),
                },
              },
            },
          }
        : {}),
      responses,
    };

    paths[pathKey][methodKey] = operation;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Foundr API",
      version: pkg.version,
      description:
        "Fractional commercial & residential real estate marketplace API. Notice: All payments operate strictly in Razorpay TEST mode (rzp_test_*) with no real money movement, and nothing on this platform constitutes investment advice.",
    },
    servers: [
      {
        url: serverOrigin,
        description: "Current deployment origin",
      },
    ],
    tags: [
      { name: "Auth", description: "Session authentication, registration, logout, and HMAC email OTP." },
      { name: "Projects", description: "Marketplace discovery, listing submission, Admin moderation, and view tracking." },
      { name: "Investments", description: "Direct inquiry commitments and Razorpay Test Mode checkout reservations." },
      { name: "Payments", description: "Checkout signature verification and payment status polling." },
      { name: "Webhooks", description: "Razorpay Test Mode outbox webhook receiver." },
      { name: "Admin", description: "Admin listing management, weekly stats, session revocation, Bull Board handoff, and Mongo DLQ replay." },
      { name: "AI", description: "Authoritative Groq LPU project risk analysis with Redis 24h caching and single-flight coalescing." },
      { name: "User", description: "Authenticated investor profile preferences and project bookmarks." },
    ],
    components: {
      securitySchemes: {
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "foundr_token",
          description: "HttpOnly HS256 JWT session cookie set by login, register, or OTP verification.",
        },
        razorpayWebhookSignature: {
          type: "apiKey",
          in: "header",
          name: "x-razorpay-signature",
          description: "HMAC-SHA256 hex digest of raw request body verified using RAZORPAY_WEBHOOK_SECRET.",
        },
      },
      schemas: {
        ErrorResponse: zodToOpenApiSchema(ErrorResponseSchema),
      },
    },
    paths,
  };
}
