import { NextResponse } from "next/server";
import { z, type ZodError } from "zod";

export const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, "Must be a valid 24-character hex ObjectId");

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, "Idempotency-Key must be between 8 and 128 characters")
  .max(128, "Idempotency-Key must be between 8 and 128 characters")
  .regex(
    /^[A-Za-z0-9_-]+$/,
    "Idempotency-Key may only contain letters, digits, '_' and '-'",
  );

export interface ValidationErrorDetail {
  path: string;
  message: string;
}

export function formatZodIssues(err: ZodError): ValidationErrorDetail[] {
  return err.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join(".") : "body",
    message: issue.message,
  }));
}

export function validationErrorResponse(
  errorMessage: string,
  details?: ValidationErrorDetail[],
): NextResponse {
  return NextResponse.json(
    {
      error: errorMessage,
      ...(details && details.length > 0 ? { details } : {}),
    },
    { status: 400 },
  );
}

function summarizeValidationMessage(details: ValidationErrorDetail[]): string {
  const first = details[0];
  if (!first) return "Invalid request payload.";
  if (first.path && first.path !== "body") {
    return `${first.path}: ${first.message}`;
  }
  return first.message;
}

type ParseResult<T> =
  | { ok: true; data: T; response?: never }
  | { ok: false; data?: never; response: NextResponse };

export async function parseJsonBody<TSchema extends z.ZodTypeAny>(
  req: Request,
  schema: TSchema,
): Promise<ParseResult<z.infer<TSchema>>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, response: validationErrorResponse("Invalid JSON body") };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const details = formatZodIssues(parsed.error);
    return {
      ok: false,
      response: validationErrorResponse(summarizeValidationMessage(details), details),
    };
  }
  return { ok: true, data: parsed.data };
}

export function parseQuery<TSchema extends z.ZodTypeAny>(
  url: string | undefined,
  schema: TSchema,
): ParseResult<z.infer<TSchema>> {
  const queryObj: Record<string, string> = {};
  if (url) {
    const searchParams = new URL(url, "http://localhost").searchParams;
    for (const [k, v] of searchParams.entries()) {
      queryObj[k] = v;
    }
  }

  const parsed = schema.safeParse(queryObj);
  if (!parsed.success) {
    const details = formatZodIssues(parsed.error).map((d) => ({
      path: d.path === "body" ? "query" : d.path,
      message: d.message,
    }));
    return {
      ok: false,
      response: validationErrorResponse(summarizeValidationMessage(details), details),
    };
  }
  return { ok: true, data: parsed.data };
}

export async function parseParams<TSchema extends z.ZodTypeAny>(
  params: Promise<unknown> | unknown,
  schema: TSchema,
): Promise<ParseResult<z.infer<TSchema>>> {
  const resolved = await params;
  const parsed = schema.safeParse(resolved);
  if (!parsed.success) {
    const details = formatZodIssues(parsed.error).map((d) => ({
      path: d.path === "body" ? "params" : d.path,
      message: d.message,
    }));
    return {
      ok: false,
      response: validationErrorResponse(summarizeValidationMessage(details), details),
    };
  }
  return { ok: true, data: parsed.data };
}

export function parseHeaders<TSchema extends z.ZodTypeAny>(
  headers: Headers,
  schema: TSchema,
  headerNames: readonly string[],
): ParseResult<z.infer<TSchema>> {
  const obj: Record<string, string | undefined> = {};
  for (const name of headerNames) {
    const val = headers.get(name);
    obj[name.toLowerCase()] = val === null ? undefined : val;
  }

  const parsed = schema.safeParse(obj);
  if (!parsed.success) {
    const details = formatZodIssues(parsed.error).map((d) => ({
      path: d.path === "body" ? "headers" : d.path,
      message: d.message,
    }));
    return {
      ok: false,
      response: validationErrorResponse(summarizeValidationMessage(details), details),
    };
  }
  return { ok: true, data: parsed.data };
}
