import { ConsoleLogger, type INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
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
  CANARY,
  createFakeUpstream,
  sessionFixture,
  signedIn,
  USER_ID,
} from "../auth/testing/fake-supabase-auth";
import type { VerifiedSupabaseClaims } from "../auth/types";
import { IDENTITY_REPOSITORY } from "../constants/repository-tokens.constants";
import { PrismaService } from "../repositories/prisma.service";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";

const claims: VerifiedSupabaseClaims = {
  aud: "authenticated",
  exp: 4_102_444_800,
  iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
  role: "authenticated",
  sub: USER_ID,
};

const GENERIC_401 = { error: "Unauthorized" };
const credentials = { email: CANARY.email, password: CANARY.password };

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

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

describe("auth proxy over HTTP", () => {
  let app: NestExpressApplication;
  const upstream = createFakeUpstream();
  const logger = new CapturingLogger();
  const consoleOutput: string[] = [];
  let ipCounter = 0;

  /** A client IP no earlier test has used, so rate-limit counters never collide. */
  function freshIp(): string {
    ipCounter += 1;
    return `203.0.113.${String(ipCounter)}`;
  }

  function post(path: string, ip = freshIp()): request.Test {
    return request(httpServer(app)).post(path).set("X-Forwarded-For", ip);
  }

  beforeAll(async () => {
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
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    // Lets each test pose as its own client IP through X-Forwarded-For.
    app.set("trust proxy", true);
    await configureApplication(app);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  beforeEach(() => {
    upstream.signInWithPassword.mockReset();
    upstream.refreshSession.mockReset();
    upstream.signOut.mockReset();
    upstream.factory.create.mockClear();
    upstream.clients.length = 0;
  });

  describe("POST /auth/login", () => {
    it("returns the session without a bearer token, uncacheable", async () => {
      upstream.signInWithPassword.mockResolvedValue(signedIn());

      const response = await post("/auth/login").send(credentials).expect(200);

      expect(response.body).toEqual({
        accessToken: CANARY.accessToken,
        refreshToken: CANARY.rotatedRefreshToken,
        expiresAt: "2027-01-15T08:00:00.000Z",
        user: { id: USER_ID, email: CANARY.email },
      });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(upstream.signInWithPassword).toHaveBeenCalledExactlyOnceWith(
        credentials,
      );
    });

    it("answers every kind of credential failure with the same 401 and body", async () => {
      const bodies = new Set<string>();

      for (const [status, code] of [
        [400, "invalid_credentials"],
        [400, "email_not_confirmed"],
        [403, "user_banned"],
        [422, "validation_failed"],
      ] as const) {
        upstream.signInWithPassword.mockResolvedValue({
          data: { user: null, session: null },
          error: new AuthApiError(`${CANARY.email} is wrong`, status, code),
        });

        const response = await post("/auth/login")
          .send(credentials)
          .expect(401);
        bodies.add(JSON.stringify(response.body));
      }

      expect([...bodies]).toEqual([JSON.stringify(GENERIC_401)]);
    });

    it("answers 503 when Supabase cannot be reached", async () => {
      upstream.signInWithPassword.mockResolvedValue({
        data: { user: null, session: null },
        error: new AuthRetryableFetchError("fetch failed", 0),
      });

      await post("/auth/login")
        .send(credentials)
        .expect(503, { error: "Service unavailable" });

      upstream.signInWithPassword.mockRejectedValue(
        new TypeError("fetch failed"),
      );

      await post("/auth/login")
        .send(credentials)
        .expect(503, { error: "Service unavailable" });
    });

    it("passes on Supabase's own rate limit as 429", async () => {
      upstream.signInWithPassword.mockResolvedValue({
        data: { user: null, session: null },
        error: new AuthApiError("slow down", 429, "over_request_rate_limit"),
      });

      await post("/auth/login")
        .send(credentials)
        .expect(429, { error: "Too many requests" });
    });

    it.each([
      ["a missing password", { email: CANARY.email }],
      ["an empty password", { email: CANARY.email, password: "" }],
      [
        "an invalid email",
        { email: "not-an-email", password: CANARY.password },
      ],
      ["an unknown field", { ...credentials, remember: true }],
      ["an empty body", {}],
    ])(
      "rejects %s with the existing validation error, before calling Supabase",
      async (_label, body) => {
        const response = await post("/auth/login").send(body).expect(400);

        expect(Object.keys(response.body as object)).toEqual(["error"]);
        expect(JSON.stringify(response.body)).not.toContain(CANARY.password);
        expect(upstream.factory.create).not.toHaveBeenCalled();
      },
    );

    it("builds a fresh Supabase client for each request", async () => {
      upstream.signInWithPassword.mockResolvedValue(signedIn());

      await post("/auth/login").send(credentials).expect(200);
      await post("/auth/login").send(credentials).expect(200);

      expect(upstream.factory.create).toHaveBeenCalledTimes(2);
      expect(new Set(upstream.clients).size).toBe(2);
    });
  });

  describe("POST /auth/refresh", () => {
    it("returns a new session without a bearer token, uncacheable", async () => {
      upstream.refreshSession.mockResolvedValue(
        signedIn(sessionFixture({ access_token: "second-access" })),
      );

      const response = await post("/auth/refresh")
        .send({ refreshToken: CANARY.refreshToken })
        .expect(200);

      expect(response.body).toMatchObject({
        accessToken: "second-access",
        user: { id: USER_ID },
      });
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("answers an invalid refresh token with the same generic 401", async () => {
      upstream.refreshSession.mockResolvedValue({
        data: { user: null, session: null },
        error: new AuthApiError(
          "Invalid Refresh Token",
          400,
          "refresh_token_not_found",
        ),
      });

      await post("/auth/refresh")
        .send({ refreshToken: CANARY.refreshToken })
        .expect(401, GENERIC_401);
    });

    it("rejects an empty or unknown body field", async () => {
      await post("/auth/refresh").send({ refreshToken: "" }).expect(400);
      await post("/auth/refresh")
        .send({ refreshToken: "x", other: 1 })
        .expect(400);
    });
  });

  describe("POST /auth/logout", () => {
    it("requires a verified bearer token", async () => {
      await post("/auth/logout")
        .send({ refreshToken: CANARY.refreshToken })
        .expect(401, GENERIC_401);
      await post("/auth/logout")
        .set("Authorization", "Bearer invalid")
        .send({ refreshToken: CANARY.refreshToken })
        .expect(401, GENERIC_401);
      expect(upstream.factory.create).not.toHaveBeenCalled();
    });

    it("answers 204 with no body once the session is revoked", async () => {
      upstream.refreshSession.mockResolvedValue(signedIn());
      upstream.signOut.mockResolvedValue({ error: null });

      const response = await post("/auth/logout")
        .set("Authorization", "Bearer valid")
        .send({ refreshToken: CANARY.refreshToken })
        .expect(204);

      expect(response.text).toBe("");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(upstream.signOut).toHaveBeenCalledExactlyOnceWith({
        scope: "local",
      });
    });

    it("refuses a refresh token that is not the caller's", async () => {
      const other = sessionFixture();
      upstream.refreshSession.mockResolvedValue(
        signedIn({
          ...other,
          user: { ...other.user, id: "30000000-0000-4000-8000-0000000000ff" },
        }),
      );

      await post("/auth/logout")
        .set("Authorization", "Bearer valid")
        .send({ refreshToken: CANARY.refreshToken })
        .expect(401, GENERIC_401);
      expect(upstream.signOut).not.toHaveBeenCalled();
    });
  });

  describe("public routes", () => {
    it("lets only login and refresh through without a token", async () => {
      upstream.signInWithPassword.mockResolvedValue(signedIn());
      upstream.refreshSession.mockResolvedValue(signedIn());

      await post("/auth/login").send(credentials).expect(200);
      await post("/auth/refresh").send({ refreshToken: "x" }).expect(200);
      await post("/auth/logout").send({ refreshToken: "x" }).expect(401);
      await request(httpServer(app)).get("/trips").expect(401, GENERIC_401);
      // Nothing is served on login's path for other methods.
      await request(httpServer(app)).get("/auth/login").expect(404);
    });
  });

  describe("rate limiting", () => {
    it("allows 5 logins a minute per client IP, then answers 429", async () => {
      const ip = freshIp();
      upstream.signInWithPassword.mockResolvedValue(signedIn());

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await post("/auth/login", ip).send(credentials).expect(200);
      }

      const limited = await post("/auth/login", ip)
        .send(credentials)
        .expect(429);

      expect(limited.body).toEqual({ error: "Too many requests" });
      expect(limited.headers["cache-control"]).toBe("no-store");
      expect(limited.headers["retry-after"]).toBeDefined();
      // The sixth attempt never reached Supabase.
      expect(upstream.signInWithPassword).toHaveBeenCalledTimes(5);
    });

    it("counts failed logins too, so guessing is limited", async () => {
      const ip = freshIp();
      upstream.signInWithPassword.mockResolvedValue({
        data: { user: null, session: null },
        error: new AuthApiError(
          "Invalid login credentials",
          400,
          "invalid_credentials",
        ),
      });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await post("/auth/login", ip).send(credentials).expect(401);
      }
      await post("/auth/login", ip).send(credentials).expect(429);
    });

    it("limits per client IP: another address is unaffected", async () => {
      const first = freshIp();
      upstream.signInWithPassword.mockResolvedValue(signedIn());

      for (let attempt = 0; attempt < 6; attempt += 1) {
        await post("/auth/login", first).send(credentials);
      }

      await post("/auth/login", first).send(credentials).expect(429);
      await post("/auth/login", freshIp()).send(credentials).expect(200);
    });

    it("keeps login and refresh counters apart", async () => {
      const ip = freshIp();
      upstream.signInWithPassword.mockResolvedValue(signedIn());
      upstream.refreshSession.mockResolvedValue(signedIn());

      for (let attempt = 0; attempt < 6; attempt += 1) {
        await post("/auth/login", ip).send(credentials);
      }

      await post("/auth/login", ip).send(credentials).expect(429);
      await post("/auth/refresh", ip).send({ refreshToken: "x" }).expect(200);
    });

    it("allows 30 refreshes a minute per client IP, then answers 429", async () => {
      const ip = freshIp();
      upstream.refreshSession.mockResolvedValue(signedIn());

      for (let attempt = 0; attempt < 30; attempt += 1) {
        await post("/auth/refresh", ip).send({ refreshToken: "x" }).expect(200);
      }

      await post("/auth/refresh", ip)
        .send({ refreshToken: "x" })
        .expect(429, { error: "Too many requests" });
    });

    it("rate-limits no other route", async () => {
      const ip = freshIp();

      for (let attempt = 0; attempt < 45; attempt += 1) {
        await request(httpServer(app))
          .get("/health")
          .set("X-Forwarded-For", ip)
          .expect(200);
        await request(httpServer(app))
          .get("/trips")
          .set("X-Forwarded-For", ip)
          .expect(401);
      }
    });
  });

  describe("headers", () => {
    it("marks errors uncacheable as well as successes", async () => {
      const refused = await post("/auth/login").send({}).expect(400);
      const unauthenticated = await post("/auth/logout")
        .send({ refreshToken: "x" })
        .expect(401);

      expect(refused.headers["cache-control"]).toBe("no-store");
      expect(unauthenticated.headers["cache-control"]).toBe("no-store");
    });

    it("answers a browser's preflight from another origin, without credentials", async () => {
      const response = await request(httpServer(app))
        .options("/auth/login")
        .set("Origin", "http://localhost:3000")
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "content-type")
        .expect(204);

      expect(response.headers["access-control-allow-origin"]).toBe("*");
      expect(response.headers["access-control-allow-methods"]).toContain(
        "POST",
      );
      expect(response.headers["access-control-allow-headers"]).toBe(
        "content-type",
      );
      expect(
        response.headers["access-control-allow-credentials"],
      ).toBeUndefined();
    });

    it("sends the CORS origin header on the login response itself", async () => {
      upstream.signInWithPassword.mockResolvedValue(signedIn());

      const response = await post("/auth/login")
        .set("Origin", "http://localhost:3000")
        .send(credentials)
        .expect(200);

      expect(response.headers["access-control-allow-origin"]).toBe("*");
    });
  });

  describe("logs", () => {
    it("never contain an email, a password or a token, on any path", async () => {
      const ip = freshIp();
      const outcomes = [
        // success
        () => upstream.signInWithPassword.mockResolvedValue(signedIn()),
        // wrong credentials, with an upstream message that echoes the secrets
        () =>
          upstream.signInWithPassword.mockResolvedValue({
            data: { user: null, session: null },
            error: new AuthApiError(
              `${CANARY.email} ${CANARY.password}`,
              400,
              "invalid_credentials",
            ),
          }),
        // upstream failure that echoes the secrets
        () =>
          upstream.signInWithPassword.mockResolvedValue({
            data: { user: null, session: null },
            error: new AuthApiError(
              `${CANARY.email} ${CANARY.password} ${CANARY.accessToken}`,
              500,
              "unexpected_failure",
            ),
          }),
        // a thrown error that echoes the secrets
        () =>
          upstream.signInWithPassword.mockRejectedValue(
            new Error(`${CANARY.email} ${CANARY.password}`),
          ),
      ];

      for (const arrange of outcomes) {
        arrange();
        await post("/auth/login", ip).send(credentials);
      }

      upstream.refreshSession.mockResolvedValue({
        data: { user: null, session: null },
        error: new AuthRetryableFetchError(
          `${CANARY.refreshToken} ${CANARY.email}`,
          0,
        ),
      });
      await post("/auth/refresh", ip).send({
        refreshToken: CANARY.refreshToken,
      });
      await post("/auth/logout", ip)
        .set("Authorization", "Bearer valid")
        .send({ refreshToken: CANARY.refreshToken });

      // validation failure and a throttled request, both carrying the secrets
      await post("/auth/login", ip).send({
        email: "bad",
        password: CANARY.password,
      });
      await post("/auth/login", ip).send(credentials);

      const everything = [...logger.lines, ...consoleOutput].join("\n");

      // The run really did log something (a 503 per failed upstream call)...
      expect(everything).toContain("Supabase Auth login failed");
      // ...and none of it holds a secret.
      for (const secret of Object.values(CANARY)) {
        expect(everything).not.toContain(secret);
      }
    });
  });
});
