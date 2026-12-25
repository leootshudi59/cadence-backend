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
import { HANDLE_LIMIT_PER_WINDOW } from "../constants/handle.constants";
import {
  CONNECTION_REPOSITORY,
  IDENTITY_REPOSITORY,
  PERSON_REPOSITORY,
  PROFILE_REPOSITORY,
} from "../constants/repository-tokens.constants";
import type {
  ConnectionListRow,
  ConnectionPair,
  ConnectionStatus,
} from "../domain/connections";
import { UniqueConstraintViolationError } from "../domain/errors";
import { dateOnlyToStoredDate } from "../domain/time";
import type { Profile } from "../generated/prisma/client";
import type { IConnectionRepository } from "../repositories/interfaces/IConnectionRepository";
import type { IPersonRepository } from "../repositories/interfaces/IPersonRepository";
import type { IProfileRepository } from "../repositories/interfaces/IProfileRepository";
import { PrismaService } from "../repositories/prisma.service";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";

/*
 * Cadencer connections over HTTP (step 55), through the real guard, validation
 * pipe, serializer, exception filter and both per-account rate limiters, with
 * only the repositories replaced by a small in-memory model that follows what
 * the database allows (one row per pair, only the addressee accepts, a party
 * sees only its own rows). What the database itself enforces (policies, the
 * pair index, the CHECKs, the two functions) is proved by the hosted suite.
 */

const TRAVELER_ID = "20000000-0000-4000-8000-000000000001";
const NOW = dateOnlyToStoredDate("2026-12-25");

/** Each number is its own account (and so its own rate-limit budgets). */
const accountFor = (n: number): string =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tokenFor = (n: number): string => `acct-${String(n)}`;

const CANARY_HANDLE = "canary_conn_7f3a";

/** The owner's rule: 30 requests a day per account. A literal, so changing the constant cannot move the test with it. */
const DAILY_REQUESTS = 30;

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

interface Person {
  handle: string | null;
  name: string;
}

interface Row {
  addresseeId: string;
  id: string;
  order: number;
  requesterId: string;
  status: ConnectionStatus;
}

function profileRecord(accountId: string, handle: string | null): Profile {
  return {
    id: accountId,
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

const HANDLE_NOT_FOUND = {
  error: "Handle not found",
  code: "HANDLE_NOT_FOUND",
};
const CONNECTION_NOT_FOUND = {
  error: "Connection not found",
  code: "CONNECTION_NOT_FOUND",
};

describe("Cadencer connections over HTTP", () => {
  let app: NestExpressApplication;
  const people = new Map<string, Person>();
  let rows: Row[] = [];
  let counter = 0;
  /** When set, the next insert loses a race to the other person's request. */
  let raceOnInsert = 0;
  let failNextWith: Error | null = null;
  const logger = new CapturingLogger();
  const consoleOutput: string[] = [];

  const idOf = (rowNumber: number): string =>
    `30000000-0000-4000-8000-${String(rowNumber).padStart(12, "0")}`;
  const samePair = (row: Row, a: string, b: string): boolean =>
    (row.requesterId === a && row.addresseeId === b) ||
    (row.requesterId === b && row.addresseeId === a);

  function addRow(
    requesterId: string,
    addresseeId: string,
    status: ConnectionStatus,
  ): Row {
    counter += 1;
    const row: Row = {
      addresseeId,
      id: idOf(counter),
      order: counter,
      requesterId,
      status,
    };
    rows.push(row);

    return row;
  }

  const handleOwner = (handle: string): string | null => {
    for (const [accountId, person] of people) {
      if (person.handle === handle) return accountId;
    }

    return null;
  };

  const connectionRepository = {
    findTargetAccountId: vi.fn<IConnectionRepository["findTargetAccountId"]>(
      (_tx, handle) => Promise.resolve(handleOwner(handle)),
    ),
    findBetween: vi.fn<IConnectionRepository["findBetween"]>(
      (_tx, accountId, otherAccountId) => {
        const row = rows.find((candidate) =>
          samePair(candidate, accountId, otherAccountId),
        );

        return Promise.resolve(
          row === undefined
            ? null
            : ({
                addresseeId: row.addresseeId,
                id: row.id,
                requesterId: row.requesterId,
                status: row.status,
              } satisfies ConnectionPair),
        );
      },
    ),
    create: vi.fn<IConnectionRepository["create"]>(
      (_tx, requesterId, addresseeId) => {
        if (failNextWith !== null) {
          const error = failNextWith;
          failNextWith = null;

          return Promise.reject(error);
        }
        // The other person's request wins the race, as the pair index decides.
        if (raceOnInsert > 0) {
          raceOnInsert -= 1;
          if (!rows.some((row) => samePair(row, requesterId, addresseeId))) {
            addRow(addresseeId, requesterId, "PENDING");
          }

          return Promise.reject(new UniqueConstraintViolationError());
        }
        if (rows.some((row) => samePair(row, requesterId, addresseeId))) {
          return Promise.reject(new UniqueConstraintViolationError());
        }

        return Promise.resolve(addRow(requesterId, addresseeId, "PENDING").id);
      },
    ),
    accept: vi.fn<IConnectionRepository["accept"]>(
      (_tx, connectionId, addresseeId) => {
        const row = rows.find(
          (candidate) =>
            candidate.id === connectionId &&
            candidate.addresseeId === addresseeId &&
            candidate.status === "PENDING",
        );
        if (row === undefined) return Promise.resolve(false);
        row.status = "ACCEPTED";

        return Promise.resolve(true);
      },
    ),
    declineIncoming: vi.fn<IConnectionRepository["declineIncoming"]>(
      (_tx, connectionId, addresseeId) => {
        const before = rows.length;
        rows = rows.filter(
          (row) =>
            !(
              row.id === connectionId &&
              row.addresseeId === addresseeId &&
              row.status === "PENDING"
            ),
        );

        return Promise.resolve(rows.length < before);
      },
    ),
    remove: vi.fn<IConnectionRepository["remove"]>(
      (_tx, connectionId, accountId) => {
        const before = rows.length;
        rows = rows.filter((row) => {
          if (row.id !== connectionId) return true;
          const mineAndPending =
            row.requesterId === accountId && row.status === "PENDING";
          const aCadencer =
            row.status === "ACCEPTED" &&
            (row.requesterId === accountId || row.addresseeId === accountId);

          return !(mineAndPending || aCadencer);
        });

        return Promise.resolve(rows.length < before);
      },
    ),
    listMine: vi.fn<IConnectionRepository["listMine"]>((tx) => {
      const me = (tx as unknown as { accountId: string }).accountId;
      const list: ConnectionListRow[] = [];

      for (const row of [...rows].sort((a, b) => b.order - a.order)) {
        if (row.requesterId !== me && row.addresseeId !== me) continue;
        const otherId =
          row.requesterId === me ? row.addresseeId : row.requesterId;
        const other = people.get(otherId);
        if (other?.handle == null) continue;

        list.push({
          connectionId: row.id,
          displayName: other.name,
          handle: other.handle,
          isRequester: row.requesterId === me,
          status: row.status,
          // Extra things a careless query might return: they must never get out.
          ...({ accountId: otherId, email: "leak@example.test" } as object),
        });
      }

      return Promise.resolve(list);
    }),
  };

  const profileRepository = {
    findById: vi.fn<IProfileRepository["findById"]>((tx) => {
      const me = (tx as unknown as { accountId: string }).accountId;
      const person = people.get(me);

      return Promise.resolve(
        person === undefined ? null : profileRecord(me, person.handle),
      );
    }),
    put: vi.fn<IProfileRepository["put"]>(),
    setHandle: vi.fn<IProfileRepository["setHandle"]>(),
  };
  const personRepository = {
    findByHandle: vi.fn<IPersonRepository["findByHandle"]>(() =>
      Promise.resolve(null),
    ),
  };

  const as = (account: number, test: request.Test) =>
    test.set("Authorization", `Bearer ${tokenFor(account)}`);
  const post = (account: number, body: unknown) =>
    as(account, request(httpServer(app)).post("/connections")).send(
      body as object,
    );
  const ask = (account: number, handle: string) => post(account, { handle });
  const list = (account: number) =>
    as(account, request(httpServer(app)).get("/connections"));
  const accept = (account: number, id: string) =>
    as(account, request(httpServer(app)).post(`/connections/${id}/accept`));
  const decline = (account: number, id: string) =>
    as(account, request(httpServer(app)).post(`/connections/${id}/decline`));
  const remove = (account: number, id: string) =>
    as(account, request(httpServer(app)).delete(`/connections/${id}`));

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
        // The "transaction" carries who is asking, so the model can follow RLS.
        execute: (
          auth: { accountId: string },
          operation: (tx: object) => Promise<unknown>,
        ) => operation({ accountId: auth.accountId }),
        executeWithVerifiedClaims: (
          _claims: unknown,
          operation: (tx: object) => Promise<unknown>,
        ) => operation({}),
      })
      .overrideProvider(IDENTITY_REPOSITORY)
      .useValue({
        findCurrentTravelerProfileId: () => Promise.resolve(TRAVELER_ID),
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
      .overrideProvider(CONNECTION_REPOSITORY)
      .useValue(connectionRepository)
      .overrideProvider(PROFILE_REPOSITORY)
      .useValue(profileRepository)
      .overrideProvider(PERSON_REPOSITORY)
      .useValue(personRepository)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await configureApplication(app);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  beforeEach(() => {
    people.clear();
    rows = [];
    counter = 0;
    raceOnInsert = 0;
    failNextWith = null;
    logger.lines.length = 0;
    consoleOutput.length = 0;
    for (const mock of Object.values(connectionRepository)) mock.mockClear();
    personRepository.findByHandle.mockClear();
    profileRepository.findById.mockClear();

    // 1 asks, 2 and 3 are asked; 4 never has anything to do with them.
    people.set(accountFor(1), { handle: "ada_one", name: "Ada One" });
    people.set(accountFor(2), { handle: "bea_two", name: "Bea T." });
    people.set(accountFor(3), { handle: "cleo_three", name: "Cleo Three" });
    people.set(accountFor(4), { handle: "dan_four", name: "Dan Four" });
    // No handle of its own.
    people.set(accountFor(5), { handle: null, name: "Eve Five" });
  });

  describe("POST /connections", () => {
    it("asks by exact handle, as typed, and answers the other person only", async () => {
      const response = await ask(1, " @Bea_Two ").expect(201);

      expect(Object.keys(response.body as object).sort()).toEqual([
        "connectionId",
        "displayName",
        "handle",
        "status",
      ]);
      expect(response.body).toEqual({
        connectionId: idOf(1),
        displayName: "Bea T.",
        handle: "bea_two",
        status: "PENDING",
      });
      expect(connectionRepository.findTargetAccountId).toHaveBeenCalledWith(
        expect.anything(),
        "bea_two",
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        addresseeId: accountFor(2),
        requesterId: accountFor(1),
        status: "PENDING",
      });
    });

    it("is never cached", async () => {
      const response = await ask(1, "bea_two").expect(201);

      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it.each([
      ["a malformed handle", "no spaces allowed"],
      ["a reserved handle", "admin"],
      ["a too short handle", "ab"],
      ["an unknown handle", "nobody_here"],
    ])("answers %s with the same 404 as the lookup", async (_why, handle) => {
      const response = await ask(1, handle).expect(404);

      expect(response.body).toEqual(HANDLE_NOT_FOUND);
      expect(rows).toHaveLength(0);
    });

    it("never reaches the database for a malformed or reserved handle", async () => {
      await ask(1, "no spaces allowed").expect(404);
      await ask(1, "admin").expect(404);

      expect(connectionRepository.findTargetAccountId).not.toHaveBeenCalled();
      expect(profileRepository.findById).not.toHaveBeenCalled();
    });

    it("needs a handle of the caller's own, whoever the target is, and says nothing about the target", async () => {
      const real = await ask(5, "bea_two").expect(409);
      const unknown = await ask(5, "nobody_here").expect(409);

      expect(real.body).toEqual(unknown.body);
      expect(real.body).toMatchObject({ code: "HANDLE_REQUIRED" });
      expect(connectionRepository.findTargetAccountId).not.toHaveBeenCalled();
      expect(rows).toHaveLength(0);
    });

    it("refuses a connection with oneself: 422 on the handle field", async () => {
      const response = await ask(1, "@ADA_ONE").expect(422);

      expect(response.body).toMatchObject({
        code: "CANNOT_CONNECT_SELF",
        field: "handle",
      });
      expect(rows).toHaveLength(0);
    });

    it("refuses a second request to the same person: 409 REQUEST_ALREADY_SENT", async () => {
      await ask(1, "bea_two").expect(201);
      const response = await ask(1, "bea_two").expect(409);

      expect(response.body).toMatchObject({
        code: "REQUEST_ALREADY_SENT",
        field: "handle",
      });
      expect(rows).toHaveLength(1);
    });

    it("refuses a request between two Cadencers: 409 ALREADY_CONNECTED, from either side", async () => {
      addRow(accountFor(1), accountFor(2), "ACCEPTED");

      const fromAsker = await ask(1, "bea_two").expect(409);
      const fromOther = await ask(2, "ada_one").expect(409);

      expect(fromAsker.body).toMatchObject({ code: "ALREADY_CONNECTED" });
      expect(fromOther.body).toMatchObject({ code: "ALREADY_CONNECTED" });
      expect(rows).toHaveLength(1);
    });

    it("turns two crossing requests into ONE connection", async () => {
      await ask(1, "bea_two").expect(201);
      const crossing = await ask(2, "ada_one").expect(201);

      expect(crossing.body).toEqual({
        connectionId: idOf(1),
        displayName: "Ada One",
        handle: "ada_one",
        status: "ACCEPTED",
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe("ACCEPTED");
      expect(connectionRepository.create).toHaveBeenCalledTimes(1);
    });

    it("recovers when the two requests are inserted at the same instant: the loser accepts the winner's", async () => {
      raceOnInsert = 1;

      const response = await ask(1, "bea_two").expect(201);

      expect(response.body).toMatchObject({
        handle: "bea_two",
        status: "ACCEPTED",
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        addresseeId: accountFor(1),
        requesterId: accountFor(2),
        status: "ACCEPTED",
      });
      expect(connectionRepository.create).toHaveBeenCalledTimes(1);
    });

    it("gives up with REQUEST_ALREADY_SENT when the retry races again", async () => {
      raceOnInsert = 5;
      // The "winner" keeps vanishing, so every attempt loses.
      connectionRepository.findBetween
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);

      const response = await ask(1, "bea_two").expect(409);

      expect(response.body).toMatchObject({ code: "REQUEST_ALREADY_SENT" });
      expect(connectionRepository.create).toHaveBeenCalledTimes(2);
    });

    it("does not retry an error that is not a race", async () => {
      failNextWith = new Error("db exploded");

      await ask(1, "bea_two").expect(500);

      expect(connectionRepository.create).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["a missing handle", {}],
      ["a handle that is not text", { handle: 7 }],
      ["an unknown key", { handle: "bea_two", accountId: "x" }],
    ])("refuses %s with 400 VALIDATION_FAILED", async (_why, body) => {
      const response = await post(1, body).expect(400);

      expect(response.body).toMatchObject({ code: "VALIDATION_FAILED" });
      expect(rows).toHaveLength(0);
    });

    it("needs a signed-in caller", async () => {
      await request(httpServer(app))
        .post("/connections")
        .send({ handle: "bea_two" })
        .expect(401);
    });
  });

  describe("GET /connections", () => {
    it("is empty to start with", async () => {
      const response = await list(1).expect(200);

      expect(response.body).toEqual({
        cadencers: [],
        incoming: [],
        outgoing: [],
      });
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("sorts the caller's connections into cadencers, incoming and outgoing, newest first", async () => {
      const cadencer = addRow(accountFor(1), accountFor(2), "ACCEPTED");
      const incoming = addRow(accountFor(3), accountFor(1), "PENDING");
      const outgoing = addRow(accountFor(1), accountFor(4), "PENDING");

      const response = await list(1).expect(200);

      expect(response.body).toEqual({
        cadencers: [
          {
            connectionId: cadencer.id,
            displayName: "Bea T.",
            handle: "bea_two",
          },
        ],
        incoming: [
          {
            connectionId: incoming.id,
            displayName: "Cleo Three",
            handle: "cleo_three",
          },
        ],
        outgoing: [
          {
            connectionId: outgoing.id,
            displayName: "Dan Four",
            handle: "dan_four",
          },
        ],
      });
    });

    it("shows each side the OTHER person, and an outsider nothing", async () => {
      const row = addRow(accountFor(1), accountFor(2), "PENDING");

      const asker = (await list(1).expect(200)).body as Record<
        string,
        unknown[]
      >;
      const asked = (await list(2).expect(200)).body as Record<
        string,
        unknown[]
      >;
      const outsider = await list(3).expect(200);

      expect(asker["outgoing"]).toEqual([
        { connectionId: row.id, displayName: "Bea T.", handle: "bea_two" },
      ]);
      expect(asked["incoming"]).toEqual([
        { connectionId: row.id, displayName: "Ada One", handle: "ada_one" },
      ]);
      expect(outsider.body).toEqual({
        cadencers: [],
        incoming: [],
        outgoing: [],
      });
    });

    it("carries exactly three fields per person, even when the repository returns more", async () => {
      addRow(accountFor(1), accountFor(2), "ACCEPTED");
      addRow(accountFor(3), accountFor(1), "PENDING");

      const response = await list(1).expect(200);
      const body = response.body as Record<string, Record<string, unknown>[]>;

      for (const group of ["cadencers", "incoming", "outgoing"]) {
        for (const person of body[group] ?? []) {
          expect(Object.keys(person).sort()).toEqual([
            "connectionId",
            "displayName",
            "handle",
          ]);
        }
      }
      expect(JSON.stringify(response.body)).not.toContain("leak@example.test");
      expect(JSON.stringify(response.body)).not.toContain(accountFor(2));
    });
  });

  describe("POST /connections/{connectionId}/accept", () => {
    it("lets the addressee accept: 200 with the other person and ACCEPTED", async () => {
      const row = addRow(accountFor(1), accountFor(2), "PENDING");

      const response = await accept(2, row.id).expect(200);

      expect(response.body).toEqual({
        connectionId: row.id,
        displayName: "Ada One",
        handle: "ada_one",
        status: "ACCEPTED",
      });
      expect(row.status).toBe("ACCEPTED");
      const call = connectionRepository.accept.mock.calls[0];
      expect(call?.slice(1, 3)).toEqual([row.id, accountFor(2)]);
      // The response time is stamped by the server: a real timestamp.
      expect(Object.prototype.toString.call(call?.[3])).toBe("[object Date]");
    });

    it.each([
      ["the requester", 1],
      ["an outsider", 3],
    ])("answers %s with 404 and changes nothing", async (_who, account) => {
      const row = addRow(accountFor(1), accountFor(2), "PENDING");

      const response = await accept(account, row.id).expect(404);

      expect(response.body).toEqual(CONNECTION_NOT_FOUND);
      expect(row.status).toBe("PENDING");
    });

    it("answers an unknown id with the same 404", async () => {
      const response = await accept(2, idOf(99)).expect(404);

      expect(response.body).toEqual(CONNECTION_NOT_FOUND);
    });

    it("answers a request that is already accepted with 404 (the second click)", async () => {
      const row = addRow(accountFor(1), accountFor(2), "PENDING");

      await accept(2, row.id).expect(200);
      const again = await accept(2, row.id).expect(404);

      expect(again.body).toEqual(CONNECTION_NOT_FOUND);
    });

    it("refuses an id that is not a UUID with 400 on connectionId", async () => {
      const response = await accept(2, "not-a-uuid").expect(400);

      expect(response.body).toMatchObject({
        code: "VALIDATION_FAILED",
        field: "connectionId",
      });
    });
  });

  describe("POST /connections/{connectionId}/decline", () => {
    it("lets the addressee decline: the row is deleted and can be asked again", async () => {
      const row = addRow(accountFor(1), accountFor(2), "PENDING");

      const response = await decline(2, row.id).expect(200);

      expect(response.body).toEqual({ deleted: true });
      expect(rows).toHaveLength(0);
      await ask(1, "bea_two").expect(201);
      expect(rows).toHaveLength(1);
    });

    it.each([
      ["the requester", 1],
      ["an outsider", 3],
    ])("answers %s with 404 and deletes nothing", async (_who, account) => {
      const row = addRow(accountFor(1), accountFor(2), "PENDING");

      const response = await decline(account, row.id).expect(404);

      expect(response.body).toEqual(CONNECTION_NOT_FOUND);
      expect(rows).toHaveLength(1);
    });

    it("never deletes a connection that is already accepted", async () => {
      const row = addRow(accountFor(1), accountFor(2), "ACCEPTED");

      await decline(2, row.id).expect(404);

      expect(rows).toHaveLength(1);
    });
  });

  describe("DELETE /connections/{connectionId}", () => {
    it("lets the requester cancel their own pending request", async () => {
      const row = addRow(accountFor(1), accountFor(2), "PENDING");

      const response = await remove(1, row.id).expect(200);

      expect(response.body).toEqual({ deleted: true });
      expect(rows).toHaveLength(0);
    });

    it("does not let the addressee delete an incoming request this way (that is decline)", async () => {
      const row = addRow(accountFor(1), accountFor(2), "PENDING");

      const response = await remove(2, row.id).expect(404);

      expect(response.body).toEqual(CONNECTION_NOT_FOUND);
      expect(rows).toHaveLength(1);
    });

    it.each([
      ["the one who asked", 1],
      ["the one who accepted", 2],
    ])("lets %s remove a Cadencer", async (_who, account) => {
      const row = addRow(accountFor(1), accountFor(2), "ACCEPTED");

      await remove(account, row.id).expect(200);

      expect(rows).toHaveLength(0);
    });

    it.each([
      ["a pending request", "PENDING" as const],
      ["a Cadencer", "ACCEPTED" as const],
    ])(
      "answers an outsider with 404 for %s and deletes nothing",
      async (_what, status) => {
        const row = addRow(accountFor(1), accountFor(2), status);

        const response = await remove(3, row.id).expect(404);

        expect(response.body).toEqual(CONNECTION_NOT_FOUND);
        expect(rows).toHaveLength(1);
      },
    );

    it("lets the same two people connect again after a removal", async () => {
      const row = addRow(accountFor(1), accountFor(2), "ACCEPTED");

      await remove(2, row.id).expect(200);
      await ask(2, "ada_one").expect(201);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        addresseeId: accountFor(1),
        requesterId: accountFor(2),
        status: "PENDING",
      });
    });
  });

  describe("the daily request budget", () => {
    // Each of these accounts is fresh, so they do not depend on one another.
    it("allows 30 requests a day per account and then answers 429, counting every attempt", async () => {
      const account = 40;
      people.set(accountFor(account), { handle: "limit_one", name: "Limit" });

      for (let attempt = 1; attempt <= DAILY_REQUESTS; attempt += 1) {
        // Every one is an unknown handle: a failed guess costs a request too.
        await ask(account, "nobody_here").expect(404);
      }
      const refused = await ask(account, "bea_two").expect(429);

      expect(refused.body).toEqual({ error: "Too many requests" });
      expect(refused.headers["retry-after"]).toBeDefined();
      expect(rows).toHaveLength(0);
    }, 60_000);

    it("counts per account: another account is not limited", async () => {
      const busy = 41;
      const calm = 42;
      people.set(accountFor(busy), { handle: "busy_one", name: "Busy" });
      people.set(accountFor(calm), { handle: "calm_one", name: "Calm" });

      for (let attempt = 1; attempt <= DAILY_REQUESTS; attempt += 1) {
        await ask(busy, "nobody_here").expect(404);
      }
      await ask(busy, "bea_two").expect(429);

      await ask(calm, "bea_two").expect(201);
    }, 60_000);

    it("does not use up the per-minute handle budget, and is not used up by it", async () => {
      const account = 43;
      people.set(accountFor(account), { handle: "split_one", name: "Split" });

      // The whole lookup budget (30 a minute) is spent...
      for (let attempt = 1; attempt <= HANDLE_LIMIT_PER_WINDOW; attempt += 1) {
        await as(
          account,
          request(httpServer(app)).get("/people/by-handle/nobody_here"),
        ).expect(404);
      }
      await as(
        account,
        request(httpServer(app)).get("/people/by-handle/nobody_here"),
      ).expect(429);

      // ...and connection requests still work: they have their own budget.
      await ask(account, "bea_two").expect(201);

      // The other way round: connection requests do not count as lookups.
      const other = 44;
      people.set(accountFor(other), { handle: "split_two", name: "Split 2" });
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        await ask(other, "nobody_here").expect(404);
      }
      for (let attempt = 1; attempt <= HANDLE_LIMIT_PER_WINDOW; attempt += 1) {
        await as(
          other,
          request(httpServer(app)).get("/people/by-handle/nobody_here"),
        ).expect(404);
      }
    }, 60_000);

    it("does not limit the other routes", async () => {
      const account = 45;
      people.set(accountFor(account), { handle: "free_one", name: "Free" });

      for (let attempt = 1; attempt <= DAILY_REQUESTS + 5; attempt += 1) {
        await list(account).expect(200);
      }
      await decline(account, idOf(98)).expect(404);
      await remove(account, idOf(98)).expect(404);
    }, 60_000);
  });

  describe("what never reaches a log", () => {
    it("holds no handle, no account id and no connection id in any log or console line", async () => {
      people.set(accountFor(60), { handle: "canary_owner", name: "Canary" });
      people.set(accountFor(61), { handle: CANARY_HANDLE, name: "Canary Two" });

      const sent = await as(60, request(httpServer(app)).post("/connections"))
        .send({ handle: CANARY_HANDLE })
        .expect(201);
      await as(60, request(httpServer(app)).post("/connections"))
        .send({ handle: CANARY_HANDLE })
        .expect(409);
      await ask(60, "canary_nobody").expect(404);
      await list(60).expect(200);
      await accept(
        61,
        (sent.body as { connectionId: string }).connectionId,
      ).expect(200);
      await remove(
        61,
        (sent.body as { connectionId: string }).connectionId,
      ).expect(200);
      failNextWith = new Error(`db exploded for ${CANARY_HANDLE}`);
      await ask(60, CANARY_HANDLE).expect(500);

      const everything = [...logger.lines, ...consoleOutput].join("\n");
      expect(everything).not.toContain(CANARY_HANDLE);
      expect(everything).not.toContain("canary_owner");
      expect(everything).not.toContain("canary_nobody");
      expect(everything).not.toContain(accountFor(60));
      expect(everything).not.toContain(accountFor(61));
      expect(everything).not.toContain(
        (sent.body as { connectionId: string }).connectionId,
      );
    });
  });
});
