import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  compileErrors as compileOpenApiErrors,
  validate as validateOpenApi,
  type APIDocument,
} from "@readme/openapi-parser";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const cookieAls = new AsyncLocalStorage<{ token?: string }>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const token = cookieAls.getStore()?.token;
      return name === "foundr_token" && token ? { value: token } : undefined;
    },
    set: () => {},
    delete: () => {},
  }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: () => {},
}));

import dbConnect from "../src/lib/db";
import { signSessionToken } from "../src/lib/auth-core";
import {
  cancelLifecycleJobs,
  getInvestmentFlowProducer,
  getInvestmentQueue,
  getLifecycleQueue,
  getPaymentsQueue,
} from "../src/lib/queue";
import { getRedisConnection } from "../src/lib/redis";
import { setRazorpayClientForTest, type RazorpayClientLike } from "../src/lib/razorpay";
import {
  AiAnalyzeBodySchema,
  CheckoutBodySchema,
  CheckoutResponseSchema,
  CreateProjectBodySchema,
  ErrorResponseSchema,
  InvestBodySchema,
  InvestResponseSchema,
  LoginBodySchema,
  LoginResponseSchema,
  PatchProfileBodySchema,
  PatchProjectBodySchema,
  ProjectsListResponseSchema,
  RazorpayWebhookPayloadSchema,
  RegisterBodySchema,
  StarToggleBodySchema,
  VerifyPaymentBodySchema,
} from "../src/lib/api-schemas";
import { objectIdSchema } from "../src/lib/validation";
import {
  OPENAPI_EXCLUDED_PATHS,
  buildOpenApiDocument,
} from "../src/lib/openapi";
import User from "../src/models/User";
import Project from "../src/models/Project";
import Payment from "../src/models/Payment";
import AuditLog from "../src/models/AuditLog";
import { POST as registerPost } from "../src/app/api/auth/register/route";
import { POST as loginPost } from "../src/app/api/auth/login/route";
import { GET as projectsGet, POST as projectsPost } from "../src/app/api/projects/route";
import { PATCH as projectPatch } from "../src/app/api/projects/[id]/route";
import { POST as investPost } from "../src/app/api/projects/[id]/invest/route";
import { POST as checkoutPost } from "../src/app/api/projects/[id]/checkout/route";
import { POST as paymentsVerifyPost } from "../src/app/api/payments/verify/route";
import { POST as webhooksPost } from "../src/app/api/webhooks/razorpay/route";
import { POST as aiAnalyzePost } from "../src/app/api/ai/analyze/route";
import { GET as openApiGet } from "../src/app/api/openapi.json/route";
import { GET as docsGet, SCALAR_CDN_SRI, SCALAR_CDN_VERSION } from "../src/app/api/docs/route";

function runWithToken<T>(token: string | undefined, fn: () => Promise<T>): Promise<T> {
  return cookieAls.run({ token }, fn);
}

function scanApiRouteFiles(apiRoot: string): Array<{ path: string; method: string }> {
  const results: Array<{ path: string; method: string }> = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.name === "route.ts") {
        const rel = path.relative(apiRoot, dir).replace(/\\/g, "/");
        const openApiPath =
          "/api" +
          (rel ? `/${rel}` : "")
            .replace(/\[([^\]]+)\]/g, "{$1}");
        const src = fs.readFileSync(full, "utf8");
        const methodRe =
          /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g;
        let m: RegExpExecArray | null;
        while ((m = methodRe.exec(src)) !== null) {
          results.push({ path: openApiPath, method: m[1] });
        }
      }
    }
  };
  walk(apiRoot);
  return results;
}

describe("Zod API Validation & OpenAPI 3.1 Specification", () => {
  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];
  const createdReservationIds: string[] = [];

  let investorId = "";
  let investorToken = "";
  let developerToken = "";
  let adminToken = "";
  let investorEmail = "";
  const testPassword = "ValidPassword!123";

  const prevPaymentsEnabled = process.env.PAYMENTS_ENABLED;
  const prevRzpKeyId = process.env.RAZORPAY_KEY_ID;
  const prevRzpKeySecret = process.env.RAZORPAY_KEY_SECRET;
  const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  beforeAll(async () => {
    const conn = await dbConnect();
    const dbName = conn.connection.db?.databaseName || "";
    expect(dbName.endsWith("_test")).toBe(true);

    const suffix = crypto.randomBytes(5).toString("hex");
    const passwordHash = await bcrypt.hash(testPassword, 10);

    const dev = await User.create({
      name: "Schema Test Dev",
      email: `schema-dev-${suffix}@foundr.local`,
      password: passwordHash,
      role: "Developer",
      city: "Bengaluru",
      companyName: "Test Builders",
    });
    createdUserIds.push(dev._id.toString());
    developerToken = await signSessionToken({
      id: dev._id.toString(),
      role: "Developer",
      name: dev.name,
      city: dev.city,
    });

    investorEmail = `schema-inv-${suffix}@foundr.local`;
    const inv = await User.create({
      name: "Schema Test Investor",
      email: investorEmail,
      password: passwordHash,
      role: "Investor",
      city: "Mumbai",
    });
    investorId = inv._id.toString();
    createdUserIds.push(investorId);
    investorToken = await signSessionToken({
      id: investorId,
      role: "Investor",
      name: inv.name,
      city: inv.city,
    });

    const adm = await User.create({
      name: "Schema Test Admin",
      email: `schema-adm-${suffix}@foundr.local`,
      password: passwordHash,
      role: "Admin",
      city: "Bengaluru",
    });
    createdUserIds.push(adm._id.toString());
    adminToken = await signSessionToken({
      id: adm._id.toString(),
      role: "Admin",
      name: adm.name,
      city: adm.city,
    });
  });

  beforeEach(() => {
    process.env.PAYMENTS_ENABLED = "false";
    process.env.RAZORPAY_KEY_ID = "rzp_test_schema_key";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_schema_secret";
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_schema_secret";
    setRazorpayClientForTest(null);
  });

  afterAll(async () => {
    process.env.PAYMENTS_ENABLED = prevPaymentsEnabled;
    process.env.RAZORPAY_KEY_ID = prevRzpKeyId;
    process.env.RAZORPAY_KEY_SECRET = prevRzpKeySecret;
    process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
    setRazorpayClientForTest(null);

    await dbConnect();
    if (createdReservationIds.length > 0) {
      await Payment.deleteMany({ reservationId: { $in: createdReservationIds } });
    }
    if (createdProjectIds.length > 0) {
      await AuditLog.deleteMany({ projectId: { $in: createdProjectIds } });
      await Project.deleteMany({ _id: { $in: createdProjectIds } });
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }

    if (process.env.REDIS_URL) {
      for (const projId of createdProjectIds) {
        await cancelLifecycleJobs(projId).catch(() => {});
      }
      await getLifecycleQueue().close().catch(() => {});
      await getInvestmentFlowProducer().close().catch(() => {});
      await getInvestmentQueue().close().catch(() => {});
      await getPaymentsQueue().close().catch(() => {});

      const redis = getRedisConnection();
      let cursor = "0";
      const keysToDel: string[] = [];
      do {
        const [nextCursor, batch] = await redis.scan(
          cursor,
          "MATCH",
          "test:*",
          "COUNT",
          100,
        );
        cursor = nextCursor;
        keysToDel.push(...batch);
      } while (cursor !== "0");
      if (keysToDel.length > 0) {
        await redis.del(...keysToDel);
      }
      await redis.quit();
    }

    await mongoose.disconnect();
  });

  it("1. enforces strict OpenAPI route parity with src/app/api/**/route.ts", () => {
    const apiDir = path.resolve(process.cwd(), "src/app/api");
    const diskOps = scanApiRouteFiles(apiDir).filter(
      (op) =>
        !OPENAPI_EXCLUDED_PATHS.includes(
          op.path as (typeof OPENAPI_EXCLUDED_PATHS)[number],
        ),
    );

    const doc = buildOpenApiDocument() as {
      paths: Record<string, Record<string, unknown>>;
    };
    const specOps: Array<{ path: string; method: string }> = [];
    for (const [p, methodsObj] of Object.entries(doc.paths)) {
      for (const m of Object.keys(methodsObj)) {
        specOps.push({ path: p, method: m.toUpperCase() });
      }
    }

    const diskSet = new Set(diskOps.map((o) => `${o.method} ${o.path}`));
    const specSet = new Set(specOps.map((o) => `${o.method} ${o.path}`));

    const missingInOpenApi = [...diskSet].filter((k) => !specSet.has(k)).sort();
    const extraInOpenApi = [...specSet].filter((k) => !diskSet.has(k)).sort();

    expect(
      missingInOpenApi,
      `Operations missing from OpenAPI registry: ${missingInOpenApi.join(", ")}`,
    ).toEqual([]);
    expect(
      extraInOpenApi,
      `Extra operations in OpenAPI registry absent from disk: ${extraInOpenApi.join(", ")}`,
    ).toEqual([]);
  });

  it("2. generates a valid OpenAPI 3.1.0 document and serves /api/openapi.json and /api/docs cleanly", async () => {
    const jsonRes = await openApiGet(
      new Request("https://foundr-gamma.vercel.app/api/openapi.json"),
    );
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("Cache-Control")).toContain("max-age=300");
    const doc = (await jsonRes.json()) as Record<string, unknown>;
    expect(doc.openapi).toBe("3.1.0");
    expect((doc.servers as Array<{ url: string }>)[0].url).toBe(
      "https://foundr-gamma.vercel.app",
    );

    const validation = await validateOpenApi(doc as unknown as APIDocument);
    expect(
      validation.valid,
      validation.valid ? undefined : compileOpenApiErrors(validation),
    ).toBe(true);
    expect(validation.specification).toBe("OpenAPI");
    expect((doc.info as { title: string }).title).toBe("Foundr API");

    const paths = doc.paths as Record<
      string,
      Record<
        string,
        {
          requestBody?: {
            content?: Record<string, { schema?: { properties?: Record<string, Record<string, unknown>> } }>;
          };
        }
      >
    >;
    const loginPwSchema =
      paths["/api/auth/login"]?.post?.requestBody?.content?.["application/json"]?.schema
        ?.properties?.password;
    expect(loginPwSchema?.minLength).toBe(1);
    expect(loginPwSchema?.maxLength).toBe(128);
    const registerPwSchema =
      paths["/api/auth/register"]?.post?.requestBody?.content?.["application/json"]?.schema
        ?.properties?.password;
    expect(registerPwSchema?.minLength).toBe(8);
    expect(registerPwSchema?.maxLength).toBe(128);

    const docsRes = await docsGet();
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers.get("Content-Type")).toContain("text/html");
    expect(docsRes.headers.get("Set-Cookie")).toBeNull();
    const html = await docsRes.text();
    expect(html).toContain('data-url="/api/openapi.json"');
    expect(html).toContain(SCALAR_CDN_VERSION);
    expect(html).toContain(`integrity="${SCALAR_CDN_SRI}"`);
    expect(html).toContain('crossorigin="anonymous"');
  });

  it("3. accepts valid domain payloads and rejects malformed/out-of-bounds inputs across every domain schema", () => {
    const validId = new mongoose.Types.ObjectId().toString();
    expect(objectIdSchema.safeParse(validId).success).toBe(true);
    expect(objectIdSchema.safeParse("not-an-objectid").success).toBe(false);

    // Auth schemas
    expect(
      RegisterBodySchema.safeParse({
        name: "  Aarav  ",
        email: "AARAV@Example.COM ",
        password: "Password!123",
        role: "Investor",
      }).data,
    ).toMatchObject({
      name: "Aarav",
      email: "aarav@example.com",
      role: "Investor",
      city: "Bengaluru",
    });
    expect(
      RegisterBodySchema.safeParse({
        name: "",
        email: "bad-email",
        password: "short",
        role: "Admin",
      }).success,
    ).toBe(false);
    expect(
      RegisterBodySchema.safeParse({
        name: "Bad",
        email: "user@example.com",
        password: "1234567",
        role: "Investor",
      }).success,
    ).toBe(false);
    expect(
      LoginBodySchema.safeParse({
        email: "user@example.com",
        password: "abc",
      }).success,
    ).toBe(true);
    expect(
      LoginBodySchema.safeParse({
        email: "user@example.com",
        password: "",
      }).success,
    ).toBe(false);
    expect(
      LoginBodySchema.safeParse({
        email: "user@example.com",
        password: "x".repeat(129),
      }).success,
    ).toBe(false);

    // Projects schema
    const validProject = {
      title: "Skyline Plaza",
      description: "Grade-A commercial tower",
      location: { address: "MG Road, Bengaluru", coordinates: [77.5946, 12.9716] },
      category: "Commercial",
      constructionStage: "Structural",
      totalValuation: 10_000_000,
      minInvestment: 500_000,
      expectedCompletion: "2028-06-01",
      imageUrls: ["https://res.cloudinary.com/demo/image/upload/tower.jpg"],
    };
    expect(CreateProjectBodySchema.safeParse(validProject).success).toBe(true);
    expect(
      CreateProjectBodySchema.safeParse({
        ...validProject,
        location: { address: "Bad", coordinates: [190, 12] },
      }).success,
    ).toBe(false);
    expect(
      CreateProjectBodySchema.safeParse({
        ...validProject,
        imageUrls: ["http://insecure.example.com/a.jpg"],
      }).success,
    ).toBe(false);
    expect(
      CreateProjectBodySchema.safeParse({
        ...validProject,
        imageUrls: Array.from(
          { length: 11 },
          (_, i) => `https://cdn.example.com/${i}.jpg`,
        ),
      }).success,
    ).toBe(false);
    expect(PatchProjectBodySchema.safeParse({}).success).toBe(false);

    // Investments, Payments, AI, User, Webhook
    expect(InvestBodySchema.safeParse({ amount: 500_000 }).success).toBe(true);
    expect(InvestBodySchema.safeParse({ amount: 500.5 }).success).toBe(false);
    expect(InvestBodySchema.safeParse({ amount: -100 }).success).toBe(false);
    expect(CheckoutBodySchema.safeParse({ amount: 2e12 }).success).toBe(false);

    expect(
      VerifyPaymentBodySchema.safeParse({
        orderId: "order_1",
        paymentId: "pay_1",
        signature: "sig_1",
      }).success,
    ).toBe(true);
    expect(
      VerifyPaymentBodySchema.safeParse({ orderId: "", paymentId: "p", signature: "s" })
        .success,
    ).toBe(false);

    expect(AiAnalyzeBodySchema.safeParse({ projectId: validId }).success).toBe(true);
    expect(AiAnalyzeBodySchema.safeParse({ projectId: "123" }).success).toBe(false);

    expect(PatchProfileBodySchema.safeParse({ city: "  Pune  " }).success).toBe(true);
    expect(PatchProfileBodySchema.safeParse({ city: "" }).success).toBe(false);

    expect(StarToggleBodySchema.safeParse({ projectId: validId }).success).toBe(true);
    expect(StarToggleBodySchema.safeParse({ projectId: "bad" }).success).toBe(false);

    expect(
      RazorpayWebhookPayloadSchema.safeParse({
        event: "payment.captured",
        extraGatewayField: "preserved",
        payload: { payment: { entity: { id: "pay_1", extraNested: true } } },
      }).success,
    ).toBe(true);
    expect(RazorpayWebhookPayloadSchema.safeParse({ payload: {} }).success).toBe(false);
  });

  it("4. enforces auth-first order (401 before 400), uniform 400 error contract, unknown-key stripping, and webhook signature-before-parse", async () => {
    // Unauthenticated caller with malformed body on protected routes -> 401 (never 400)
    const unauthProjRes = await runWithToken(undefined, () =>
      projectsPost(
        new Request("http://localhost/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{invalid json",
        }),
      ),
    );
    expect(unauthProjRes.status).toBe(401);

    const unauthCheckoutRes = await runWithToken(undefined, () =>
      checkoutPost(
        new Request("http://localhost/api/projects/bad-id/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ amount: -1 }),
        }),
        { params: Promise.resolve({ id: "bad-id" }) },
      ),
    );
    expect(unauthCheckoutRes.status).toBe(401);

    // Malformed bodies across representative routes return 400 with { error, details? }
    const badJsonRegister = await registerPost(
      new Request("http://localhost/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad json",
      }),
    );
    expect(badJsonRegister.status).toBe(400);
    expect(await badJsonRegister.json()).toEqual({ error: "Invalid JSON body" });

    const badLogin = await loginPost(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "not-an-email", password: "123" }),
      }),
    );
    expect(badLogin.status).toBe(400);
    const badLoginJson = await badLogin.json();
    expect(ErrorResponseSchema.safeParse(badLoginJson).success).toBe(true);
    expect(Array.isArray(badLoginJson.details) && badLoginJson.details.length > 0).toBe(
      true,
    );

    const badCreateProj = await runWithToken(developerToken, () =>
      projectsPost(
        new Request("http://localhost/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "No Coords" }),
        }),
      ),
    );
    expect(badCreateProj.status).toBe(400);
    expect(ErrorResponseSchema.safeParse(await badCreateProj.json()).success).toBe(
      true,
    );

    const badPatch = await runWithToken(adminToken, () =>
      projectPatch(
        new Request("http://localhost/api/projects/bad-id", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "Live" }),
        }),
        { params: Promise.resolve({ id: "bad-id" }) },
      ),
    );
    expect(badPatch.status).toBe(400);

    const badInvest = await runWithToken(investorToken, () =>
      investPost(
        new Request(
          `http://localhost/api/projects/${new mongoose.Types.ObjectId().toString()}/invest`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ amount: 123.45 }),
          },
        ),
        { params: Promise.resolve({ id: new mongoose.Types.ObjectId().toString() }) },
      ),
    );
    expect(badInvest.status).toBe(400);

    process.env.PAYMENTS_ENABLED = "true";
    const badCheckout = await runWithToken(investorToken, () =>
      checkoutPost(
        new Request(
          `http://localhost/api/projects/${new mongoose.Types.ObjectId().toString()}/checkout`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": "short",
            },
            body: JSON.stringify({ amount: 100_000 }),
          },
        ),
        { params: Promise.resolve({ id: new mongoose.Types.ObjectId().toString() }) },
      ),
    );
    expect(badCheckout.status).toBe(400);

    const badVerify = await runWithToken(investorToken, () =>
      paymentsVerifyPost(
        new Request("http://localhost/api/payments/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderId: "", paymentId: "", signature: "" }),
        }),
      ),
    );
    expect(badVerify.status).toBe(400);

    const badAi = await aiAnalyzePost(
      new Request("http://localhost/api/ai/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: "bad-objectid" }),
      }),
    );
    expect(badAi.status).toBe(400);

    // Webhook verifies raw-body HMAC BEFORE JSON parsing (invalid JSON + bad sig fails 400 on signature)
    const badSigWebhook = await webhooksPost(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": "bad-sig",
          "x-razorpay-event-id": "evt_1",
        },
        body: "<<<not valid json>>>",
      }),
    );
    expect(badSigWebhook.status).toBe(400);
    expect(await badSigWebhook.json()).toEqual({
      error: "Invalid or missing Razorpay webhook signature.",
    });

    // Unknown body keys on /register never reach MongoDB
    const unknownTestEmail = `strip-${crypto.randomBytes(4).toString("hex")}@foundr.local`;
    const regStripRes = await registerPost(
      new Request("http://localhost/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Stripped User",
          email: unknownTestEmail,
          password: testPassword,
          role: "Investor",
          digestOptIn: false,
          extraEvilRole: "Admin",
          starredProjects: [new mongoose.Types.ObjectId().toString()],
        }),
      }),
    );
    expect(regStripRes.status).toBe(201);
    const created = await User.findOne({ email: unknownTestEmail }).lean();
    expect(created).not.toBeNull();
    createdUserIds.push(created!._id.toString());
    expect(created!.role).toBe("Investor");
    expect(created!.digestOptIn).toBe(true); // unknown digestOptIn was stripped, schema default applied
    expect((created as unknown as Record<string, unknown>).extraEvilRole).toBeUndefined();
    expect(created!.starredProjects).toEqual([]);
  });

  it("5. validates real handler success responses against declared OpenAPI response schemas", async () => {
    // 1. Login response contract
    const loginRes = await loginPost(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: investorEmail, password: testPassword }),
      }),
    );
    expect(loginRes.status).toBe(200);
    const loginJson = await loginRes.json();
    expect(LoginResponseSchema.safeParse(loginJson).success).toBe(true);

    // 2. Create project -> approve -> listProjects contract
    const createRes = await runWithToken(developerToken, () =>
      projectsPost(
        new Request("http://localhost/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Contract Verification Square",
            description: "Automated contract validation project.",
            location: { address: "BKC, Mumbai", coordinates: [72.86, 19.06] },
            category: "Commercial",
            constructionStage: "Structural",
            totalValuation: 2_000_000,
            minInvestment: 200_000,
            expectedCompletion: "2028-12-01",
            imageUrls: ["https://placehold.co/600x400"],
          }),
        }),
      ),
    );
    expect(createRes.status).toBe(201);
    const createdPayload = (await createRes.json()) as {
      project: { _id: string };
    };
    const projId = createdPayload.project._id;
    createdProjectIds.push(projId);

    const approveRes = await runWithToken(adminToken, () =>
      projectPatch(
        new Request(`http://localhost/api/projects/${projId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "Live", isVerified: true }),
        }),
        { params: Promise.resolve({ id: projId }) },
      ),
    );
    expect(approveRes.status).toBe(200);

    const listRes = await projectsGet(new Request("http://localhost/api/projects"));
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(ProjectsListResponseSchema.safeParse(listJson).success).toBe(true);

    // 3. Direct invest contract (PAYMENTS_ENABLED=false)
    process.env.PAYMENTS_ENABLED = "false";
    const invRes = await runWithToken(investorToken, () =>
      investPost(
        new Request(`http://localhost/api/projects/${projId}/invest`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `contract-inv-${crypto.randomBytes(4).toString("hex")}`,
          },
          body: JSON.stringify({ amount: 200_000 }),
        }),
        { params: Promise.resolve({ id: projId }) },
      ),
    );
    expect(invRes.status).toBe(200);
    const invJson = await invRes.json();
    expect(InvestResponseSchema.safeParse(invJson).success).toBe(true);

    // 4. Checkout reservation contract (PAYMENTS_ENABLED=true)
    process.env.PAYMENTS_ENABLED = "true";
    const mockClient: RazorpayClientLike = {
      orders: {
        create: async (params) => ({
          id: `order_contract_${crypto.randomBytes(4).toString("hex")}`,
          status: "created",
          amount: params.amount,
          currency: params.currency,
          receipt: params.receipt,
        }),
        fetch: async (orderId) => ({
          id: orderId,
          status: "created",
          amount: 20_000_000,
          currency: "INR",
        }),
        fetchPayments: async () => ({ items: [] }),
      },
      payments: {
        fetch: async (paymentId) => ({
          id: paymentId,
          order_id: "order_mock",
          status: "authorized",
          amount: 20_000_000,
          currency: "INR",
        }),
        refund: async (paymentId) => ({
          id: `rfnd_${crypto.randomBytes(4).toString("hex")}`,
          payment_id: paymentId,
          status: "processed",
        }),
      },
    };
    setRazorpayClientForTest(mockClient);

    const chkRes = await runWithToken(investorToken, () =>
      checkoutPost(
        new Request(`http://localhost/api/projects/${projId}/checkout`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `contract-chk-${crypto.randomBytes(4).toString("hex")}`,
          },
          body: JSON.stringify({ amount: 200_000 }),
        }),
        { params: Promise.resolve({ id: projId }) },
      ),
    );
    expect(chkRes.status).toBe(200);
    const chkJson = (await chkRes.json()) as { reservationId: string };
    createdReservationIds.push(chkJson.reservationId);
    expect(CheckoutResponseSchema.safeParse(chkJson).success).toBe(true);
  });

  it("6. enforces login non-empty (<=128) contract with generic 401 on short wrong passwords while keeping 8-char register minimum", async () => {
    const legacyEmail = `legacy-short-${crypto.randomBytes(4).toString("hex")}@foundr.local`;
    const legacyShortPw = "short5"; // 6 chars (< 8)
    const legacyHash = await bcrypt.hash(legacyShortPw, 10);
    const legacyUser = await User.create({
      name: "Legacy Short Password User",
      email: legacyEmail,
      password: legacyHash,
      role: "Investor",
      city: "Bengaluru",
    });
    createdUserIds.push(legacyUser._id.toString());

    // 1. 3-character wrong password on /api/auth/login -> 401 "Invalid credentials" (never 400)
    const shortWrongRes = await loginPost(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.11",
        },
        body: JSON.stringify({ email: legacyEmail, password: "abc" }),
      }),
    );
    expect(shortWrongRes.status).toBe(401);
    expect(await shortWrongRes.json()).toEqual({ error: "Invalid credentials" });

    // 2. Existing account with stored password shorter than 8 characters can still log in -> 200
    const shortValidRes = await loginPost(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.12",
        },
        body: JSON.stringify({ email: legacyEmail, password: legacyShortPw }),
      }),
    );
    expect(shortValidRes.status).toBe(200);
    const shortValidJson = await shortValidRes.json();
    expect(LoginResponseSchema.safeParse(shortValidJson).success).toBe(true);

    // 3. Empty or missing password on /api/auth/login -> 400 standard error contract
    const emptyPwRes = await loginPost(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.13",
        },
        body: JSON.stringify({ email: legacyEmail, password: "" }),
      }),
    );
    expect(emptyPwRes.status).toBe(400);
    const emptyPwJson = await emptyPwRes.json();
    expect(ErrorResponseSchema.safeParse(emptyPwJson).success).toBe(true);
    expect(Array.isArray(emptyPwJson.details) && emptyPwJson.details.length > 0).toBe(true);

    const missingPwRes = await loginPost(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.16",
        },
        body: JSON.stringify({ email: legacyEmail }),
      }),
    );
    expect(missingPwRes.status).toBe(400);
    const missingPwJson = await missingPwRes.json();
    expect(ErrorResponseSchema.safeParse(missingPwJson).success).toBe(true);
    expect(Array.isArray(missingPwJson.details) && missingPwJson.details.length > 0).toBe(true);

    // 4. 129-character password on /api/auth/login -> 400 standard error contract
    const tooLongPwRes = await loginPost(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.14",
        },
        body: JSON.stringify({ email: legacyEmail, password: "x".repeat(129) }),
      }),
    );
    expect(tooLongPwRes.status).toBe(400);
    const tooLongPwJson = await tooLongPwRes.json();
    expect(ErrorResponseSchema.safeParse(tooLongPwJson).success).toBe(true);
    expect(Array.isArray(tooLongPwJson.details) && tooLongPwJson.details.length > 0).toBe(true);

    // 5. Register with a 7-character password -> 400 standard error contract
    const shortRegRes = await registerPost(
      new Request("http://localhost/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.15",
        },
        body: JSON.stringify({
          name: "Short Register",
          email: `short-reg-${crypto.randomBytes(4).toString("hex")}@foundr.local`,
          password: "1234567",
          role: "Investor",
        }),
      }),
    );
    expect(shortRegRes.status).toBe(400);
    const shortRegJson = await shortRegRes.json();
    expect(ErrorResponseSchema.safeParse(shortRegJson).success).toBe(true);
    expect(Array.isArray(shortRegJson.details) && shortRegJson.details.length > 0).toBe(true);
  });
});
