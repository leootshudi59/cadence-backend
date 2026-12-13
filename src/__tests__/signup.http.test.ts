import { randomUUID } from "node:crypto";
import { ConsoleLogger, type INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { AuthApiError } from "@supabase/supabase-js";
import type { Server } from "node:http";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AppModule } from "../app.module";
import { configureApplication } from "../app.bootstrap";
import { SupabaseAuthClientFactory } from "../auth/supabase-auth-client.factory";
import { SupabaseJwtVerifier } from "../auth/supabase-jwt-verifier";
import {
  createFakeUpstream,
  sessionFixture,
  signedIn,
  USER_ID,
} from "../auth/testing/fake-supabase-auth";
import type { VerifiedSupabaseClaims } from "../auth/types";
import { IDENTITY_REPOSITORY } from "../constants/repository-tokens.constants";
import { EMAIL_SENDER, EmailDeliveryError } from "../email/email-sender";
import { PrismaService } from "../repositories/prisma.service";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import {
  createFakeEmailSender,
  SIGNUP_CANARY,
} from "../signup/testing/fake-supabase-admin";

/*
 * Sign-up over HTTP: the real AppModule, guard, throttler, filter, validation
 * pipe, SignupService, SupabaseAdminClient and auth-js. Only the network is
 * faked: a small GoTrue that follows the server's source (generate_link creates
 * an unconfirmed user, regenerates the code of an unconfirmed one and ignores
 * its password, answers 422 email_exists for a confirmed one; recovery answers
 * 404 for an unknown address), and Supabase's verify (the anon client), and the
 * email sender.
 */

const GENERIC_401 = { error: "Unauthorized" };
const ACCEPTED = { status: "verification_sent" };
const claims: VerifiedSupabaseClaims = {
  aud: "authenticated",
  exp: 4_102_444_800,
  iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
  role: "authenticated",
  sub: USER_ID,
};

const EMAIL = SIGNUP_CANARY.email;
const PASSWORD = SIGNUP_CANARY.password;

/** Captures everything Nest logs, in every level, as plain text. */
class CapturingLogger extends ConsoleLogger {
  readonly lines: string[] = [];

  constructor() {
    super("test", {
      logLevels: ["debug", "error", "fatal", "log", "verbose", "warn"],
    });
  }

  protected override printMessages(messages: unknown[]): void {
    this.lines.push(
      messages.map((message) => JSON.stringify(message)).join(" "),
    );
  }

  protected override printStackTrace(stack: string): void {
    this.lines.push(stack);
  }
}

interface Account {
  readonly id: string;
  readonly email: string;
  password: string;
  confirmed: boolean;
  code: string;
}

interface SupabaseCall {
  readonly authorization: string | null;
  readonly body: Record<string, unknown> | undefined;
  readonly method: string;
  readonly path: string;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function goTrueError(status: number, code: string, message: string): Response {
  return json(status, { code: status, error_code: code, msg: message });
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;

  return input instanceof URL ? input.href : input.url;
}

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

describe("sign-up over HTTP", () => {
  let app: NestExpressApplication;
  const upstream = createFakeUpstream();
  const sender = createFakeEmailSender();
  const logger = new CapturingLogger();
  const consoleOutput: string[] = [];
  const fetchMock = vi.fn<typeof fetch>();
  let ipCounter = 0;

  // The simulated GoTrue.
  const accounts = new Map<string, Account>();
  const calls: SupabaseCall[] = [];
  const issuedCodes: string[] = [];
  let codeCounter = 100_000;
  /** Set by a test to make the next admin calls fail in a chosen way. */
  let failAdmin: (() => Response | Promise<Response>) | undefined;

  function nextCode(): string {
    codeCounter += 1;
    const code = String(codeCounter);
    issuedCodes.push(code);
    return code;
  }

  function userBody(account: Account): Record<string, unknown> {
    return {
      id: account.id,
      aud: "authenticated",
      role: "",
      email: account.email,
      ...(account.confirmed
        ? {
            email_confirmed_at: "2026-12-13T09:00:00Z",
            confirmed_at: "2026-12-13T09:00:00Z",
          }
        : {}),
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {},
      created_at: "2026-12-13T09:00:00Z",
      updated_at: "2026-12-13T09:00:00Z",
    };
  }

  function linkBody(
    account: Account,
    code: string,
    type: string,
  ): Record<string, unknown> {
    return {
      action_link: `https://example.test/auth/v1/verify?token=hashed-${code}`,
      email_otp: code,
      hashed_token: `hashed-${code}`,
      redirect_to: "https://example.test",
      verification_type: type,
      ...userBody(account),
    };
  }

  function generateLink(body: Record<string, unknown>): Response {
    const email = body["email"] as string;
    const existing = accounts.get(email);

    if (body["type"] === "recovery") {
      if (existing === undefined) {
        return goTrueError(404, "user_not_found", `no user ${email}`);
      }

      return json(200, linkBody(existing, nextCode(), "recovery"));
    }

    if (body["type"] !== "signup") {
      return goTrueError(400, "validation_failed", "unsupported type");
    }

    if (existing?.confirmed === true) {
      return goTrueError(
        422,
        "email_exists",
        "A user with this email address has already been registered",
      );
    }

    if (existing !== undefined) {
      // Real GoTrue: a new code, the OLD password kept, ours ignored.
      existing.code = nextCode();
      return json(200, linkBody(existing, existing.code, "signup"));
    }

    const account: Account = {
      id: randomUUID(),
      email,
      password: body["password"] as string,
      confirmed: false,
      code: nextCode(),
    };
    accounts.set(email, account);

    return json(200, linkBody(account, account.code, "signup"));
  }

  function updateUser(id: string, body: Record<string, unknown>): Response {
    const account = [...accounts.values()].find((entry) => entry.id === id);

    if (account === undefined) {
      return goTrueError(404, "user_not_found", "User not found");
    }

    if (typeof body["password"] === "string") {
      account.password = body["password"];
      // Real GoTrue: changing a password clears every one-time code the account
      // holds, the sign-up code included. A code generated BEFORE the change is
      // dead afterwards (found by the hosted sign-up test).
      account.code = "";
    }

    return json(200, userBody(account));
  }

  async function supabase(
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> {
    const url = new URL(urlOf(input));
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;

    calls.push({
      authorization: new Headers(init?.headers).get("authorization"),
      body,
      method,
      path: url.pathname,
    });

    if (failAdmin !== undefined) return failAdmin();

    if (
      method === "POST" &&
      url.pathname === "/auth/v1/admin/generate_link" &&
      body !== undefined
    ) {
      return generateLink(body);
    }

    const update = /^\/auth\/v1\/admin\/users\/([^/]+)$/.exec(url.pathname);

    if (method === "PUT" && update?.[1] !== undefined && body !== undefined) {
      return updateUser(update[1], body);
    }

    throw new Error(`Unexpected Supabase call ${method} ${url.pathname}`);
  }

  /** Supabase's `verify` for the anon client: the code works once. */
  function verifyOtp(params: { email: string; token: string; type: string }) {
    const account = accounts.get(params.email);

    if (
      params.type === "signup" &&
      account !== undefined &&
      !account.confirmed &&
      account.code === params.token
    ) {
      account.confirmed = true;

      return Promise.resolve(
        signedIn(
          sessionFixture({
            user: {
              ...sessionFixture().user,
              id: account.id,
              email: account.email,
            },
          }),
        ),
      );
    }

    return Promise.resolve({
      data: { user: null, session: null },
      error: new AuthApiError(
        `Token has expired or is invalid (${params.email} ${params.token})`,
        403,
        "otp_expired",
      ),
    });
  }

  /** A client IP no earlier request has used, so rate-limit counters never collide. */
  function freshIp(): string {
    ipCounter += 1;
    return `198.51.${String(Math.floor(ipCounter / 250))}.${String((ipCounter % 250) + 1)}`;
  }

  function post(path: string, ip = freshIp()): request.Test {
    return request(httpServer(app)).post(path).set("X-Forwarded-For", ip);
  }

  function signup(
    body: Record<string, unknown> = { email: EMAIL, password: PASSWORD },
    ip?: string,
  ): request.Test {
    return post("/auth/signup", ip).send(body);
  }

  function resend(email: string = EMAIL, ip?: string): request.Test {
    return post("/auth/signup/resend", ip).send({ email });
  }

  function verify(
    code: string,
    email: string = EMAIL,
    ip?: string,
  ): request.Test {
    return post("/auth/verify", ip).send({ email, code });
  }

  function lastCode(): string {
    return issuedCodes.at(-1) as string;
  }

  function adminPaths(): string[] {
    return calls.map((call) => `${call.method} ${call.path}`);
  }

  beforeAll(async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SIGNUP_CANARY.serviceRoleKey);

    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleOutput.push(args.map(String).join(" "));
      });
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .setLogger(logger)
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(RlsUnitOfWork)
      .useValue({
        executeWithVerifiedClaims: (
          _claims: VerifiedSupabaseClaims,
          operation: (transaction: object) => Promise<unknown>,
        ) => operation({}),
      })
      .overrideProvider(IDENTITY_REPOSITORY)
      .useValue({
        findCurrentTravelerProfileId: vi.fn().mockResolvedValue(null),
      })
      .overrideProvider(SupabaseJwtVerifier)
      .useValue({
        verify: vi.fn((token: string) =>
          token === "valid"
            ? Promise.resolve(claims)
            : Promise.reject(new Error("Invalid token")),
        ),
      })
      .overrideProvider(SupabaseAuthClientFactory)
      .useValue(upstream.factory)
      // The REAL SupabaseAdminClient stays; only the network under it is faked.
      .overrideProvider(EMAIL_SENDER)
      .useValue(sender)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.set("trust proxy", true);
    vi.stubGlobal("fetch", fetchMock);
    await configureApplication(app);
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    accounts.clear();
    calls.length = 0;
    failAdmin = undefined;
    sender.sent.length = 0;
    sender.send.mockReset();
    sender.send.mockImplementation((message) => {
      sender.sent.push(message);
      return Promise.resolve();
    });
    fetchMock.mockReset();
    fetchMock.mockImplementation(supabase);
    upstream.verifyOtp.mockReset();
    upstream.verifyOtp.mockImplementation(verifyOtp);
    upstream.signInWithPassword.mockReset();
    upstream.factory.create.mockClear();
    upstream.clients.length = 0;
  });

  describe("POST /auth/signup", () => {
    it("creates the account, sets the password, emails the code and answers 202", async () => {
      const response = await signup().expect(202);

      expect(response.body).toEqual(ACCEPTED);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(accounts.get(EMAIL)).toMatchObject({
        confirmed: false,
        password: PASSWORD,
      });
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.to).toBe(EMAIL);
      expect(sender.sent[0]?.text).toContain(lastCode());
    });

    it("talks to Supabase only through two admin calls, each with the service-role key", async () => {
      await signup().expect(202);

      // The code is generated AFTER the password is set, because setting it
      // clears any code generated before.
      expect(adminPaths()).toEqual([
        "POST /auth/v1/admin/generate_link",
        "PUT /auth/v1/admin/users/" + (accounts.get(EMAIL)?.id as string),
        "POST /auth/v1/admin/generate_link",
      ]);
      for (const call of calls) {
        expect(call.authorization).toBe(
          `Bearer ${SIGNUP_CANARY.serviceRoleKey}`,
        );
      }
      // No Supabase email is ever requested: this API sends the code itself.
      expect(adminPaths().join(" ")).not.toMatch(
        /invite|\/recover|\/otp|\/resend|\/signup\b/,
      );
    });

    it("never returns the code or the password", async () => {
      const response = await signup().expect(202);

      expect(JSON.stringify(response.body)).not.toContain(lastCode());
      expect(JSON.stringify(response.body)).not.toContain(PASSWORD);
      expect(JSON.stringify(response.headers)).not.toContain(lastCode());
    });

    it("gives a new, an unconfirmed and a confirmed address the very same answer", async () => {
      const answers = new Set<string>();
      const record = (response: request.Response): void => {
        answers.add(
          JSON.stringify({
            status: response.status,
            body: response.body as unknown,
            cache: response.headers["cache-control"],
            type: response.headers["content-type"],
          }),
        );
      };

      record(await signup().expect(202)); // new
      record(await signup().expect(202)); // now existing and unconfirmed
      await verify(lastCode()).expect(200);
      record(await signup().expect(202)); // now confirmed

      expect(answers.size).toBe(1);
    });

    it("sends nothing and changes nothing for a confirmed account", async () => {
      await signup().expect(202);
      await verify(lastCode()).expect(200);
      sender.sent.length = 0;
      calls.length = 0;

      await signup({
        email: EMAIL,
        password: "another-password-entirely",
      }).expect(202);

      expect(sender.sent).toEqual([]);
      expect(accounts.get(EMAIL)?.password).toBe(PASSWORD);
      expect(adminPaths()).toEqual(["POST /auth/v1/admin/generate_link"]);
    });

    it("lets the last attempt win on an unconfirmed account: a pre-registered password is replaced and its code dies", async () => {
      // An attacker registers the victim's address with a password of their own.
      await signup({
        email: EMAIL,
        password: "attacker-chosen-password",
      }).expect(202);
      const attackersCode = lastCode();
      sender.sent.length = 0;

      // The real owner signs up with theirs.
      await signup({ email: EMAIL, password: PASSWORD }).expect(202);

      expect(accounts.get(EMAIL)?.password).toBe(PASSWORD);
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.text).toContain(lastCode());
      expect(lastCode()).not.toBe(attackersCode);
      // The code that went with the attacker's attempt no longer works.
      await verify(attackersCode).expect(401, GENERIC_401);
      await verify(lastCode()).expect(200);
    });

    it.each([
      [
        "a password shorter than 8 characters",
        { email: EMAIL, password: "1234567" },
      ],
      ["a password over 72 bytes", { email: EMAIL, password: "é".repeat(37) }],
      ["no password", { email: EMAIL }],
      ["no email", { password: PASSWORD }],
      ["an invalid email", { email: "not-an-email", password: PASSWORD }],
      ["an unknown field", { email: EMAIL, password: PASSWORD, admin: true }],
      ["an empty body", {}],
    ])(
      "rejects %s with the existing validation error, before calling anything",
      async (_label, body) => {
        const response = await signup(body).expect(400);

        expect(Object.keys(response.body as object)).toEqual(["error"]);
        expect(JSON.stringify(response.body)).not.toContain(PASSWORD);
        expect(calls).toEqual([]);
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it("accepts a password of exactly 8 characters and one of exactly 72 bytes", async () => {
      await signup({ email: EMAIL, password: "12345678" }).expect(202);
      await signup({
        email: "second.canary@example.test",
        password: "é".repeat(36),
      }).expect(202);
    });

    it("answers a password Supabase's policy refuses with a fixed 400, sending nothing", async () => {
      failAdmin = () =>
        json(422, {
          code: 422,
          error_code: "weak_password",
          msg: `Password ${PASSWORD} is too weak for ${EMAIL}`,
          weak_password: { reasons: ["length"] },
        });

      const response = await signup().expect(400);

      expect(response.body).toEqual({
        error: "Password does not meet the requirements",
      });
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("answers an address Supabase refuses with a fixed 400", async () => {
      failAdmin = () =>
        goTrueError(400, "email_address_invalid", `${EMAIL} is invalid`);

      await signup().expect(400, { error: "Email address is not accepted" });
    });

    it.each([
      [
        "Supabase is unreachable",
        () => Promise.reject(new TypeError("fetch failed")),
      ],
      [
        "Supabase answers 500",
        () => goTrueError(500, "unexpected_failure", "boom"),
      ],
      ["Supabase answers 502", () => json(502, {})],
      [
        "Supabase rejects the service-role key",
        () => goTrueError(401, "bad_jwt", "invalid JWT"),
      ],
      [
        "Supabase says the caller is not an admin",
        () => goTrueError(403, "not_admin", "not admin"),
      ],
      ["Supabase answers something odd", () => goTrueError(422, "odd", "odd")],
    ])("answers 503, never 401, when %s", async (_label, outage) => {
      failAdmin = outage;

      await signup().expect(503, { error: "Service unavailable" });
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("passes on Supabase's own rate limit as 429", async () => {
      failAdmin = () =>
        goTrueError(429, "over_request_rate_limit", "slow down");

      await signup().expect(429, { error: "Too many requests" });
    });

    it("answers 503 when the email provider fails, with the account left unconfirmed for a retry", async () => {
      sender.send.mockRejectedValue(new EmailDeliveryError(500));

      await signup().expect(503, { error: "Service unavailable" });
      expect(accounts.get(EMAIL)?.confirmed).toBe(false);

      // The retry succeeds and the owner can finish.
      sender.send.mockImplementation((message) => {
        sender.sent.push(message);
        return Promise.resolve();
      });
      await signup().expect(202);
      await verify(lastCode()).expect(200);
    });
  });

  describe("POST /auth/verify", () => {
    it("confirms the account with the emailed code and returns the session", async () => {
      await signup().expect(202);

      const response = await verify(lastCode()).expect(200);

      expect(response.body).toMatchObject({
        accessToken: expect.any(String) as string,
        refreshToken: expect.any(String) as string,
        user: { email: EMAIL },
      });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(accounts.get(EMAIL)?.confirmed).toBe(true);
      expect(upstream.verifyOtp).toHaveBeenCalledExactlyOnceWith({
        email: EMAIL,
        token: lastCode(),
        type: "signup",
      });
    });

    it("accepts a code only once", async () => {
      await signup().expect(202);
      const code = lastCode();

      await verify(code).expect(200);
      await verify(code).expect(401, GENERIC_401);
    });

    it("answers a wrong code, an unknown address and a stale code with the same generic 401", async () => {
      await signup().expect(202);
      const stale = lastCode();
      await resend().expect(202);

      const answers = new Set<string>();
      for (const response of [
        await verify("000000"), // wrong
        await verify(lastCode(), "nobody.canary@example.test"), // unknown address
        await verify(stale), // replaced by the resend
      ]) {
        expect(response.status).toBe(401);
        answers.add(JSON.stringify(response.body));
      }

      expect([...answers]).toEqual([JSON.stringify(GENERIC_401)]);
    });

    it.each([
      ["letters", "abcdef"],
      ["too few digits", "12345"],
      ["too many digits", "12345678901"],
      ["spaces inside", "123 456"],
      ["an empty code", ""],
    ])(
      "rejects %s with the existing validation error, before calling Supabase",
      async (_label, code) => {
        await verify(code).expect(400);

        expect(upstream.factory.create).not.toHaveBeenCalled();
      },
    );

    it("rejects an unknown field and a missing email", async () => {
      await post("/auth/verify")
        .send({ email: EMAIL, code: "123456", extra: 1 })
        .expect(400);
      await post("/auth/verify").send({ code: "123456" }).expect(400);
    });

    it("answers 503 when Supabase cannot be reached and passes on its rate limit", async () => {
      upstream.verifyOtp.mockResolvedValue({
        data: { user: null, session: null },
        error: new AuthApiError("boom", 500, "unexpected_failure"),
      });
      await verify("123456").expect(503, { error: "Service unavailable" });

      upstream.verifyOtp.mockResolvedValue({
        data: { user: null, session: null },
        error: new AuthApiError("slow", 429, "over_request_rate_limit"),
      });
      await verify("123456").expect(429, { error: "Too many requests" });
    });

    it("leaves login for an unconfirmed account at the same generic 401", async () => {
      await signup().expect(202);
      upstream.signInWithPassword.mockResolvedValue({
        data: { user: null, session: null },
        error: new AuthApiError(
          "Email not confirmed",
          400,
          "email_not_confirmed",
        ),
      });

      const response = await post("/auth/login")
        .send({ email: EMAIL, password: PASSWORD })
        .expect(401);

      expect(response.body).toEqual(GENERIC_401);
    });
  });

  describe("POST /auth/signup/resend", () => {
    it("emails a new code to an unconfirmed account, leaving its password alone", async () => {
      await signup().expect(202);
      const first = lastCode();
      sender.sent.length = 0;
      calls.length = 0;

      await resend().expect(202, ACCEPTED);

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.text).toContain(lastCode());
      expect(lastCode()).not.toBe(first);
      expect(accounts.get(EMAIL)?.password).toBe(PASSWORD);
      expect(adminPaths()).toEqual([
        "POST /auth/v1/admin/generate_link", // the recovery probe
        "POST /auth/v1/admin/generate_link", // the new sign-up code
      ]);
      expect(calls.map((call) => call.body?.["type"])).toEqual([
        "recovery",
        "signup",
      ]);
      // The probe's code is never what gets emailed.
      expect(issuedCodes.at(-2)).not.toBe(lastCode());
      expect(sender.sent[0]?.text).not.toContain(issuedCodes.at(-2) as string);
      await verify(first).expect(401, GENERIC_401);
      await verify(lastCode()).expect(200);
      expect(accounts.get(EMAIL)?.password).toBe(PASSWORD);
    });

    it("does nothing for an address with no account, and creates none", async () => {
      await resend("nobody.canary@example.test").expect(202, ACCEPTED);

      expect(sender.sent).toEqual([]);
      expect(accounts.size).toBe(0);
      expect(calls.map((call) => call.body?.["type"])).toEqual(["recovery"]);
    });

    it("does nothing for a confirmed account", async () => {
      await signup().expect(202);
      await verify(lastCode()).expect(200);
      sender.sent.length = 0;

      await resend().expect(202, ACCEPTED);

      expect(sender.sent).toEqual([]);
    });

    it("gives an unknown, an unconfirmed and a confirmed address the very same answer", async () => {
      const answers = new Set<string>();
      const record = (response: request.Response): void => {
        answers.add(
          JSON.stringify({
            status: response.status,
            body: response.body as unknown,
            cache: response.headers["cache-control"],
          }),
        );
      };

      record(await resend("nobody.canary@example.test"));
      await signup().expect(202);
      record(await resend());
      await verify(lastCode()).expect(200);
      record(await resend());

      expect(answers.size).toBe(1);
    });

    it("rejects a bad body before calling anything", async () => {
      await post("/auth/signup/resend").send({}).expect(400);
      await post("/auth/signup/resend").send({ email: "nope" }).expect(400);
      await post("/auth/signup/resend")
        .send({ email: EMAIL, password: PASSWORD })
        .expect(400);

      expect(calls).toEqual([]);
    });

    it("answers 503 when Supabase or the email provider fails", async () => {
      await signup().expect(202);

      failAdmin = () => Promise.reject(new TypeError("fetch failed"));
      await resend().expect(503, { error: "Service unavailable" });

      failAdmin = undefined;
      sender.send.mockRejectedValue(new EmailDeliveryError(503));
      await resend().expect(503, { error: "Service unavailable" });
    });
  });

  describe("public routes", () => {
    it("opens exactly sign-up, resend and verify, besides login and refresh", async () => {
      await signup().expect(202);
      await resend().expect(202);
      await verify("000000").expect(401);

      await post("/auth/logout")
        .send({ refreshToken: "x" })
        .expect(401, GENERIC_401);
      await request(httpServer(app)).get("/trips").expect(401, GENERIC_401);
      // Nothing is served on these paths for other methods.
      await request(httpServer(app)).get("/auth/signup").expect(404);
      await request(httpServer(app)).get("/auth/verify").expect(404);
    });

    it("answers a browser's preflight for sign-up from another origin", async () => {
      const response = await request(httpServer(app))
        .options("/auth/signup")
        .set("Origin", "http://localhost:3000")
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "content-type")
        .expect(204);

      expect(response.headers["access-control-allow-origin"]).toBe("*");
      expect(response.headers["access-control-allow-methods"]).toContain(
        "POST",
      );
    });

    it("marks every sign-up response uncacheable, errors and throttled ones included", async () => {
      for (const response of [
        await signup({}),
        await resend(),
        await verify("000000"),
      ]) {
        expect(response.headers["cache-control"]).toBe("no-store");
      }
    });
  });

  describe("rate limiting", () => {
    function retryAfter(response: request.Response): number {
      return Number(response.headers["retry-after"]);
    }

    it("allows 5 sign-ups an hour per client IP, then answers 429 without calling Supabase", async () => {
      const ip = freshIp();

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await signup(
          {
            email: `person${String(attempt)}.canary@example.test`,
            password: PASSWORD,
          },
          ip,
        ).expect(202);
      }
      calls.length = 0;

      const limited = await signup(undefined, ip).expect(429);

      expect(limited.body).toEqual({ error: "Too many requests" });
      expect(limited.headers["cache-control"]).toBe("no-store");
      // An hour-long window, not a minute-long one.
      expect(retryAfter(limited)).toBeGreaterThan(3000);
      expect(retryAfter(limited)).toBeLessThanOrEqual(3600);
      expect(calls).toEqual([]);
    });

    it("allows 3 resends an hour per client IP, then answers 429", async () => {
      const ip = freshIp();

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await resend(EMAIL, ip).expect(202);
      }

      const limited = await resend(EMAIL, ip).expect(429);

      expect(limited.body).toEqual({ error: "Too many requests" });
      expect(retryAfter(limited)).toBeGreaterThan(3000);
    });

    it("allows 10 verifications per 15 minutes per client IP, then answers 429", async () => {
      const ip = freshIp();

      for (let attempt = 0; attempt < 10; attempt += 1) {
        await verify("000000", EMAIL, ip).expect(401);
      }

      const limited = await verify("000000", EMAIL, ip).expect(429);

      expect(limited.body).toEqual({ error: "Too many requests" });
      // A quarter-hour window.
      expect(retryAfter(limited)).toBeGreaterThan(600);
      expect(retryAfter(limited)).toBeLessThanOrEqual(900);
    });

    it("counts failed verifications too, so guessing a code is limited", async () => {
      const ip = freshIp();
      await signup().expect(202);
      const code = lastCode();

      for (let attempt = 0; attempt < 10; attempt += 1) {
        await verify("000000", EMAIL, ip).expect(401);
      }

      // Even the right code is refused once the limit is hit.
      await verify(code, EMAIL, ip).expect(429);
    });

    it("keeps the sign-up, resend, verify and login counters apart", async () => {
      const ip = freshIp();

      for (let attempt = 0; attempt < 6; attempt += 1) {
        await signup(undefined, ip);
      }
      await signup(undefined, ip).expect(429);

      await resend(EMAIL, ip).expect(202);
      await verify("000000", EMAIL, ip).expect(401);
      upstream.signInWithPassword.mockResolvedValue(signedIn());
      await post("/auth/login", ip)
        .send({ email: EMAIL, password: PASSWORD })
        .expect(200);
    });

    it("leaves login at 5 a minute", async () => {
      const ip = freshIp();
      upstream.signInWithPassword.mockResolvedValue(signedIn());

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await post("/auth/login", ip)
          .send({ email: EMAIL, password: PASSWORD })
          .expect(200);
      }
      const limited = await post("/auth/login", ip)
        .send({ email: EMAIL, password: PASSWORD })
        .expect(429);

      expect(retryAfter(limited)).toBeLessThanOrEqual(60);
    });

    it("limits per client IP: another address is unaffected", async () => {
      const first = freshIp();

      for (let attempt = 0; attempt < 6; attempt += 1) {
        await resend(EMAIL, first);
      }

      await resend(EMAIL, first).expect(429);
      await resend(EMAIL, freshIp()).expect(202);
    });
  });

  describe("logs and responses", () => {
    it("never contain an email, a password, a code or the service-role key, on any path", async () => {
      const echo = [
        SIGNUP_CANARY.email,
        SIGNUP_CANARY.password,
        SIGNUP_CANARY.code,
        SIGNUP_CANARY.serviceRoleKey,
        SIGNUP_CANARY.accessToken,
      ].join(" ");
      const responses: request.Response[] = [];
      const run = async (test: request.Test): Promise<void> => {
        responses.push(await test);
      };

      // Success paths.
      await run(signup());
      await run(resend());
      await run(verify(lastCode()));
      await run(signup()); // confirmed now: silent
      await run(resend()); // confirmed now: silent
      await run(resend("nobody.canary@example.test"));
      await run(verify("000000"));

      // Failure paths whose upstream errors echo every secret.
      for (const outage of [
        () => goTrueError(500, "unexpected_failure", echo),
        () => goTrueError(401, "bad_jwt", echo),
        () => goTrueError(429, "over_request_rate_limit", echo),
        () =>
          json(422, {
            error_code: "weak_password",
            msg: echo,
            weak_password: { reasons: ["length"] },
          }),
        () => goTrueError(400, "email_address_invalid", echo),
        () => Promise.reject(new Error(echo)),
        () => Promise.reject(new TypeError(echo)),
      ]) {
        failAdmin = outage;
        await run(signup());
        await run(resend());
      }
      failAdmin = undefined;

      // The email provider fails with an error that echoes them.
      sender.send.mockRejectedValue(new Error(echo));
      await run(
        signup({ email: "second.canary@example.test", password: PASSWORD }),
      );
      await run(resend("second.canary@example.test"));
      sender.send.mockRejectedValue(new EmailDeliveryError(500));
      await run(resend("second.canary@example.test"));

      // Validation failures and throttled requests carrying the secrets.
      await run(signup({ email: EMAIL, password: "short" }));
      await run(
        post("/auth/verify").send({
          email: EMAIL,
          code: SIGNUP_CANARY.password,
        }),
      );
      const ip = freshIp();
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await run(signup({ email: EMAIL, password: PASSWORD }, ip));
      }

      const logs = [...logger.lines, ...consoleOutput].join("\n");
      const secrets = [
        SIGNUP_CANARY.password,
        SIGNUP_CANARY.serviceRoleKey,
        SIGNUP_CANARY.code,
        SIGNUP_CANARY.accessToken,
        SIGNUP_CANARY.email,
        // every code the simulated Supabase actually issued
        ...issuedCodes,
      ];

      // The run really did log something...
      expect(logs).toContain("Supabase Auth admin signup failed");
      expect(logs).toContain("Supabase Auth admin resend failed");
      expect(logs).toContain("Sign-up signup email failed");
      // ...and none of it holds a secret.
      for (const secret of secrets) {
        expect(logs, `logs hold ${secret.slice(0, 8)}…`).not.toContain(secret);
      }

      // Responses carry none of them either, except a session's own email.
      const bodies = responses
        .filter((response) => response.status !== 200)
        .map(
          (response) =>
            JSON.stringify(response.body) + JSON.stringify(response.headers),
        );
      for (const secret of secrets) {
        for (const body of bodies) {
          expect(body).not.toContain(secret);
        }
      }
    });
  });
});
