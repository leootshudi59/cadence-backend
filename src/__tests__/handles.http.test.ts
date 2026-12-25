import { ConsoleLogger, type INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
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
import { SupabaseJwtVerifier } from "../auth/supabase-jwt-verifier";
import type { VerifiedSupabaseClaims } from "../auth/types";
import {
  HANDLE_LIMIT_PER_WINDOW,
  HANDLE_THROTTLE_WINDOW_MS,
} from "../constants/handle.constants";
import {
  IDENTITY_REPOSITORY,
  PERSON_REPOSITORY,
  PROFILE_REPOSITORY,
} from "../constants/repository-tokens.constants";
import { UniqueConstraintViolationError } from "../domain/errors";
import { dateOnlyToStoredDate } from "../domain/time";
import type { Profile } from "../generated/prisma/client";
import type {
  IPersonRepository,
  PersonByHandle,
} from "../repositories/interfaces/IPersonRepository";
import type { IProfileRepository } from "../repositories/interfaces/IProfileRepository";
import { PrismaService } from "../repositories/prisma.service";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";

/*
 * Handles over HTTP (step 54): the exact lookup and setting a handle, through
 * the real guard, validation pipe, serializer, exception filter and per-account
 * rate limiter, with only the repositories faked. What the database function
 * itself does (exact equality, three columns) is proved by the hosted suite.
 */

const TRAVELER_ID = "20000000-0000-4000-8000-000000000001";
const NOW = dateOnlyToStoredDate("2026-12-24");

/** Each number is its own account (and so its own rate-limit budget). */
const accountFor = (n: number): string =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tokenFor = (n: number): string => `acct-${String(n)}`;

const CANARY_HANDLE = "canary_handle_7f3a";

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

function profileRecord(handle: string | null): Profile {
  return {
    id: accountFor(1),
    email: "someone@example.test",
    displayName: "Someone",
    avatarUrl: null,
    handle,
    ingestionAlias: null,
    locale: "fr-FR",
    homeIanaZone: "Europe/Paris",
    baseCurrency: "EUR",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const NOT_FOUND_BODY = { error: "Handle not found", code: "HANDLE_NOT_FOUND" };

describe("handles over HTTP", () => {
  let app: NestExpressApplication;
  let linkedTraveler: string | null = TRAVELER_ID;
  let setHandleOutcome: "ok" | "taken" | "no-profile" | "failure" = "ok";
  const people = new Map<string, PersonByHandle>();
  const logger = new CapturingLogger();
  const consoleOutput: string[] = [];

  const personRepository = {
    findByHandle: vi.fn<IPersonRepository["findByHandle"]>((_tx, handle) =>
      Promise.resolve(people.get(handle) ?? null),
    ),
  };
  const profileRepository = {
    findById: vi
      .fn<IProfileRepository["findById"]>()
      .mockResolvedValue(profileRecord("current_handle")),
    put: vi
      .fn<IProfileRepository["put"]>()
      .mockResolvedValue(profileRecord("current_handle")),
    setHandle: vi.fn<IProfileRepository["setHandle"]>((_tx, _id, handle) => {
      if (setHandleOutcome === "taken") {
        return Promise.reject(new UniqueConstraintViolationError());
      }
      if (setHandleOutcome === "failure") {
        return Promise.reject(new Error(`db exploded for ${handle}`));
      }
      return Promise.resolve(
        setHandleOutcome === "no-profile" ? null : profileRecord(handle),
      );
    }),
  };

  const lookup = (account: number, path: string) =>
    request(httpServer(app))
      .get(`/people/by-handle/${path}`)
      .set("Authorization", `Bearer ${tokenFor(account)}`);
  const putHandle = (account: number, body: unknown) =>
    request(httpServer(app))
      .put("/profile/handle")
      .set("Authorization", `Bearer ${tokenFor(account)}`)
      .send(body as object);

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
        execute: (
          _auth: unknown,
          operation: (tx: object) => Promise<unknown>,
        ) => operation({}),
        executeWithVerifiedClaims: (
          _claims: unknown,
          operation: (tx: object) => Promise<unknown>,
        ) => operation({}),
      })
      .overrideProvider(IDENTITY_REPOSITORY)
      .useValue({
        findCurrentTravelerProfileId: () => Promise.resolve(linkedTraveler),
      })
      .overrideProvider(SupabaseJwtVerifier)
      .useValue({
        verify: (token: string): Promise<VerifiedSupabaseClaims> => {
          const match = /^acct-(\d+)$/.exec(token);
          if (match?.[1] === undefined) return Promise.reject(new Error("bad"));

          return Promise.resolve({
            aud: "authenticated",
            exp: 4_102_444_800,
            iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
            role: "authenticated",
            email: "someone@example.test",
            sub: accountFor(Number(match[1])),
          });
        },
      })
      .overrideProvider(PERSON_REPOSITORY)
      .useValue(personRepository)
      .overrideProvider(PROFILE_REPOSITORY)
      .useValue(profileRepository)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await configureApplication(app);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  beforeEach(() => {
    linkedTraveler = TRAVELER_ID;
    setHandleOutcome = "ok";
    people.clear();
    personRepository.findByHandle.mockClear();
    profileRepository.setHandle.mockClear();
    profileRepository.put.mockClear();
  });

  describe("GET /people/by-handle/{handle}", () => {
    it("finds a person by their exact handle: the handle, a name and isSelf, nothing else", async () => {
      // The repository hands back MORE than the contract allows: none of it may leak.
      people.set("marie_d", {
        displayName: "Marie D.",
        handle: "marie_d",
        isSelf: false,
        id: "99999999-0000-4000-8000-000000000001",
        email: "marie@example.test",
        travelerId: TRAVELER_ID,
        profileId: accountFor(9),
      } as PersonByHandle);

      const response = await lookup(10, "marie_d").expect(200);

      expect(response.body).toEqual({
        handle: "marie_d",
        displayName: "Marie D.",
        isSelf: false,
      });
      expect(Object.keys(response.body as object).sort()).toEqual([
        "displayName",
        "handle",
        "isSelf",
      ]);
      expect(JSON.stringify(response.body)).not.toContain("example.test");
    });

    it("normalizes what was typed: '%40Marie_D%20' is 'marie_d'", async () => {
      people.set("marie_d", {
        displayName: "Marie D.",
        handle: "marie_d",
        isSelf: false,
      });

      const response = await lookup(11, "%40Marie_D%20").expect(200);

      expect(personRepository.findByHandle).toHaveBeenCalledTimes(1);
      expect(personRepository.findByHandle.mock.calls[0]?.[1]).toBe("marie_d");
      expect(response.body).toMatchObject({ handle: "marie_d" });
    });

    it("tells the caller when the handle is their own", async () => {
      people.set("current_handle", {
        displayName: "Me",
        handle: "current_handle",
        isSelf: true,
      });

      const response = await lookup(12, "current_handle").expect(200);

      expect(response.body).toMatchObject({ isSelf: true });
    });

    it("never caches the answer", async () => {
      people.set("marie_d", {
        displayName: "Marie D.",
        handle: "marie_d",
        isSelf: false,
      });

      const response = await lookup(13, "marie_d").expect(200);

      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("is exact only: a prefix, an extension, a near miss or a wildcard finds nothing", async () => {
      people.set("leo_travel", {
        displayName: "Leo T.",
        handle: "leo_travel",
        isSelf: false,
      });

      for (const guess of [
        "leo_trave", // a prefix
        "leo_travels", // an extension
        "leo_trave_", // `_` is a wildcard in SQL LIKE: it must stay literal
        "leo", // a shorter prefix
        "leo_travel%25", // a literal `%`
        "leo_travel*",
        "le0_travel", // a near miss
      ]) {
        const response = await lookup(14, guess).expect(404);
        expect(response.body, guess).toEqual(NOT_FOUND_BODY);
      }

      // Every guess that is a well-formed handle reached the repository AS
      // TYPED (nothing appended, nothing replaced); the others never did.
      expect(personRepository.findByHandle.mock.calls.map((c) => c[1])).toEqual(
        ["leo_trave", "leo_travels", "leo_trave_", "leo", "le0_travel"],
      );
      // ...and the real one is still found.
      await lookup(14, "LEO_TRAVEL").expect(200);
    });

    it("answers the SAME 404 for a malformed, a reserved and an unknown handle", async () => {
      const bodies: unknown[] = [];
      for (const handle of [
        "ab",
        "admin",
        "someone_unknown",
        "a".repeat(40),
        "le-o",
      ]) {
        bodies.push((await lookup(15, handle).expect(404)).body);
      }

      for (const body of bodies) expect(body).toEqual(NOT_FOUND_BODY);
      // Only the well-formed, unreserved unknown handle read the database.
      expect(personRepository.findByHandle).toHaveBeenCalledTimes(1);
    });

    it("answers 401 without a valid token and never reads the database", async () => {
      await request(httpServer(app))
        .get("/people/by-handle/marie_d")
        .expect(401, { error: "Unauthorized" });
      await request(httpServer(app))
        .get("/people/by-handle/marie_d")
        .set("Authorization", "Bearer nonsense")
        .expect(401, { error: "Unauthorized" });
      expect(personRepository.findByHandle).not.toHaveBeenCalled();
    });

    it("offers no list, no search and no prefix route", async () => {
      const token = `Bearer ${tokenFor(16)}`;
      const server = httpServer(app);

      for (const path of [
        "/people",
        "/people/",
        "/people?handle=le",
        "/people?prefix=le",
        "/people/search?q=le",
        "/people/by-handle",
        "/people/by-handle/",
      ]) {
        const response = await request(server)
          .get(path)
          .set("Authorization", token);
        expect(response.status, path).toBe(404);
        expect(response.body, path).toMatchObject({ code: "NOT_FOUND" });
      }
      await request(server)
        .post("/people/by-handle/leo")
        .set("Authorization", token)
        .expect(404);
      expect(personRepository.findByHandle).not.toHaveBeenCalled();
    });

    it("answers a malformed percent escape with a plain 400 (a broken URL, not a handle), never a 500", async () => {
      const response = await lookup(17, "%E0%A4%A").expect(400);

      expect(response.body).not.toHaveProperty("code");
      expect(personRepository.findByHandle).not.toHaveBeenCalled();
    });
  });

  describe("PUT /profile/handle", () => {
    it("sets the handle, normalized, and answers the profile with it", async () => {
      const response = await putHandle(20, { handle: "@Leo_Travel " }).expect(
        200,
      );

      expect(profileRepository.setHandle).toHaveBeenCalledTimes(1);
      expect(profileRepository.setHandle.mock.calls[0]?.[2]).toBe("leo_travel");
      expect(response.body).toMatchObject({ handle: "leo_travel" });
      expect(Object.keys(response.body as object)).toEqual(
        expect.arrayContaining(["id", "email", "displayName", "handle"]),
      );
    });

    it.each([
      ["too short", "ab"],
      ["too long", "a".repeat(21)],
      ["a dash", "le-o"],
      ["empty", ""],
    ])(
      "refuses a handle that is %s: 400 HANDLE_INVALID on `handle`",
      async (_why, handle) => {
        const response = await putHandle(21, { handle }).expect(400);

        expect(response.body).toMatchObject({
          code: "HANDLE_INVALID",
          field: "handle",
        });
        expect(profileRepository.setHandle).not.toHaveBeenCalled();
      },
    );

    it("refuses a reserved handle: 400 HANDLE_RESERVED on `handle`", async () => {
      const response = await putHandle(22, { handle: "@Admin" }).expect(400);

      expect(response.body).toMatchObject({
        code: "HANDLE_RESERVED",
        field: "handle",
      });
      expect(profileRepository.setHandle).not.toHaveBeenCalled();
    });

    it("answers 409 HANDLE_TAKEN when another account holds it", async () => {
      setHandleOutcome = "taken";

      const response = await putHandle(23, { handle: "taken_one" }).expect(409);

      expect(response.body).toMatchObject({
        code: "HANDLE_TAKEN",
        field: "handle",
      });
    });

    it("needs a traveler of its own: 409 TRAVELER_REQUIRED, nothing written", async () => {
      linkedTraveler = null;

      const response = await putHandle(24, { handle: "leo_travel" }).expect(
        409,
      );

      expect(response.body).toMatchObject({ code: "TRAVELER_REQUIRED" });
      expect(profileRepository.setHandle).not.toHaveBeenCalled();
    });

    it("answers 404 PROFILE_NOT_FOUND for an account with no profile", async () => {
      setHandleOutcome = "no-profile";

      const response = await putHandle(25, { handle: "leo_travel" }).expect(
        404,
      );

      expect(response.body).toMatchObject({ code: "PROFILE_NOT_FOUND" });
    });

    it.each([
      ["no handle", {}, "handle"],
      ["a number", { handle: 5 }, "handle"],
      ["null", { handle: null }, "handle"],
      ["an unknown key", { handle: "leo_travel", admin: true }, "admin"],
    ])(
      "refuses a body with %s: VALIDATION_FAILED",
      async (_why, body, field) => {
        const response = await putHandle(26, body).expect(400);

        expect(response.body).toMatchObject({
          code: "VALIDATION_FAILED",
          field,
        });
        expect(profileRepository.setHandle).not.toHaveBeenCalled();
      },
    );

    it("is not a field of the full replace: PUT /profile refuses it, and never writes one", async () => {
      const full = {
        displayName: "Someone",
        locale: "fr-FR",
        homeIanaZone: "Europe/Paris",
        baseCurrency: "EUR",
      };

      const refused = await request(httpServer(app))
        .put("/profile")
        .set("Authorization", `Bearer ${tokenFor(27)}`)
        .send({ ...full, handle: "sneaky_one" })
        .expect(400);
      expect(refused.body).toMatchObject({
        code: "VALIDATION_FAILED",
        field: "handle",
      });

      const response = await request(httpServer(app))
        .put("/profile")
        .set("Authorization", `Bearer ${tokenFor(27)}`)
        .send(full)
        .expect(200);
      expect(profileRepository.put).toHaveBeenCalledTimes(1);
      expect(
        Object.keys(profileRepository.put.mock.calls[0]?.[1] ?? {}),
      ).not.toContain("handle");
      // ...and what it answers still shows the handle the account has.
      expect(response.body).toMatchObject({ handle: "current_handle" });
    });

    it("GET /profile shows the handle, or null while there is none", async () => {
      const server = httpServer(app);
      const get = () =>
        request(server)
          .get("/profile")
          .set("Authorization", `Bearer ${tokenFor(28)}`);

      expect((await get().expect(200)).body).toMatchObject({
        handle: "current_handle",
      });

      profileRepository.findById.mockResolvedValueOnce(profileRecord(null));
      expect((await get().expect(200)).body).toMatchObject({ handle: null });
    });
  });

  describe("the per-account request budget", () => {
    it("is the owner's budget: 30 calls a minute", () => {
      expect(HANDLE_LIMIT_PER_WINDOW).toBe(30);
      expect(HANDLE_THROTTLE_WINDOW_MS).toBe(60_000);
    });

    it(`lets ${String(HANDLE_LIMIT_PER_WINDOW)} calls through, then answers 429 with no code`, async () => {
      for (let call = 1; call <= HANDLE_LIMIT_PER_WINDOW; call += 1) {
        const response = await lookup(30, "nobody_here");
        expect(response.status, `call ${String(call)}`).toBe(404);
      }

      const blocked = await lookup(30, "nobody_here").expect(429);

      expect(blocked.body).toEqual({ error: "Too many requests" });
      expect(blocked.headers["retry-after"]).toBeDefined();
      expect(personRepository.findByHandle).toHaveBeenCalledTimes(
        HANDLE_LIMIT_PER_WINDOW,
      );
    });

    it("counts the lookup and setting a handle in ONE budget", async () => {
      for (let call = 1; call < HANDLE_LIMIT_PER_WINDOW; call += 1) {
        await lookup(31, "nobody_here").expect(404);
      }
      await putHandle(31, { handle: "leo_travel" }).expect(200);

      // The budget is spent: both routes are refused now.
      await lookup(31, "nobody_here").expect(429);
      await putHandle(31, { handle: "leo_travel" }).expect(429);
    });

    it("counts a refused handle too (a wrong guess is still a guess)", async () => {
      for (let call = 1; call <= HANDLE_LIMIT_PER_WINDOW; call += 1) {
        await lookup(32, "a").expect(404);
      }

      await lookup(32, "marie_d").expect(429);
    });

    it("is per account: one account's budget never limits another's", async () => {
      for (let call = 0; call < HANDLE_LIMIT_PER_WINDOW + 1; call += 1) {
        await lookup(33, "nobody_here");
      }
      await lookup(33, "nobody_here").expect(429);

      await lookup(34, "nobody_here").expect(404);
    });

    it("does not count anonymous calls against anyone, nor limit other routes", async () => {
      for (let call = 0; call < HANDLE_LIMIT_PER_WINDOW + 5; call += 1) {
        await request(httpServer(app)).get("/people/by-handle/leo").expect(401);
      }
      // The profile reads and the full replace are not behind this budget.
      for (let call = 0; call < HANDLE_LIMIT_PER_WINDOW + 5; call += 1) {
        await request(httpServer(app))
          .get("/profile")
          .set("Authorization", `Bearer ${tokenFor(35)}`)
          .expect(200);
      }
      await lookup(35, "nobody_here").expect(404);
    });
  });

  describe("logs", () => {
    it("never hold the looked-up handle, the new handle or the account", async () => {
      people.set(CANARY_HANDLE, {
        displayName: "Canary C.",
        handle: CANARY_HANDLE,
        isSelf: false,
      });

      await lookup(40, CANARY_HANDLE).expect(200);
      await lookup(40, `${CANARY_HANDLE}_missing`).expect(404);
      await putHandle(40, { handle: CANARY_HANDLE }).expect(200);
      setHandleOutcome = "taken";
      await putHandle(40, { handle: CANARY_HANDLE }).expect(409);
      // A server failure is the one thing the API logs: by error NAME only.
      setHandleOutcome = "failure";
      const failed = await putHandle(40, { handle: CANARY_HANDLE }).expect(500);
      expect(failed.body).toEqual({ error: "Internal server error" });

      const everything = [...logger.lines, ...consoleOutput].join("\n");
      expect(everything).toContain("Unhandled API failure (Error)");
      expect(everything).not.toContain(CANARY_HANDLE);
      expect(everything).not.toContain(accountFor(40));
    });
  });
});
