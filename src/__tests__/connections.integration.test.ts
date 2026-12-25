import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../app.module";
import { configureApplication } from "../app.bootstrap";
import { SupabaseJwtVerifier } from "../auth/supabase-jwt-verifier";
import type { RequestAuth, VerifiedSupabaseClaims } from "../auth/types";
import { hasRlsRuntimeEnvironment } from "../config/environment";
import { CONNECTION_REPOSITORY } from "../constants/repository-tokens.constants";
import {
  connectionStateResponseSchema,
  getConnectionsResponseSchema,
} from "../dtos/connection";
import { UniqueConstraintViolationError } from "../domain/errors";
import type { IConnectionRepository } from "../repositories/interfaces/IConnectionRepository";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import { ConnectionService } from "../services/connection.service";

/*
 * Hosted proof of Cadencer connections (step 55), with three fixed accounts
 * wiped before and after, through the real API and `rls_client`:
 *
 *   A, B and C each have a profile, a linked traveler and a handle.
 *   - A asks B by handle; B sees it as incoming with ONLY a handle and a name;
 *     C sees, accepts, declines and deletes nothing; the requester cannot
 *     accept; the database itself refuses what the API never tries;
 *   - B accepts and both see each other as Cadencers; being Cadencers gives B NO
 *     access to A's traveler, health, dietary, medication or documents;
 *   - a decline deletes the request and a new one can be sent; crossing requests
 *     (even at the same instant) become ONE connection; either side removes.
 */

const ids = {
  a: "98500000-0000-4000-8000-000000000001",
  b: "98500000-0000-4000-8000-000000000002",
  c: "98500000-0000-4000-8000-000000000003",
} as const;
type Who = keyof typeof ids;
const WHO = ["a", "b", "c"] as const satisfies readonly Who[];
const tokens: Record<Who, string> = {
  a: "connections-integration-token-a",
  b: "connections-integration-token-b",
  c: "connections-integration-token-c",
};
const handles: Record<Who, string> = {
  a: "hosted_conn_a",
  b: "hosted_conn_b",
  c: "hosted_conn_c",
};
const names: Record<Who, string> = {
  a: "Ada Hosted",
  b: "Bea Hosted",
  c: "Cleo Hosted",
};
const emailOf = (who: Who): string => `connections-${who}@seed.cadence.local`;

function claimsFor(who: Who): VerifiedSupabaseClaims {
  return {
    aud: "authenticated",
    email: emailOf(who),
    exp: 4_102_444_800,
    iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
    role: "authenticated",
    sub: ids[who],
  };
}

const authFor = (who: Who): RequestAuth => ({
  accountId: ids[who],
  claims: claimsFor(who),
  travelerProfileId: null,
  userId: ids[who],
});

const httpServer = (app: INestApplication): Server =>
  app.getHttpServer() as Server;

class RolledBack extends Error {}

interface Attempt {
  /** Rows the statement affected, or null when it failed. */
  count: number | null;
  /** The database's own message when it failed. */
  error: string | null;
}

describe.skipIf(!hasRlsRuntimeEnvironment())(
  "Nest hosted Cadencer connections through rls_client",
  () => {
    let app: INestApplication;
    let rls: RlsUnitOfWork;
    let travelerOfA = "";

    const as = (who: Who, test: request.Test) =>
      test.set("Authorization", `Bearer ${tokens[who]}`);
    const get = (who: Who, path: string) =>
      as(who, request(httpServer(app)).get(path));
    const post = (who: Who, path: string, body?: object) =>
      as(who, request(httpServer(app)).post(path)).send(body ?? {});
    const del = (who: Who, path: string) =>
      as(who, request(httpServer(app)).delete(path));
    const ask = (who: Who, handle: string) =>
      post(who, "/connections", { handle });
    const accept = (who: Who, id: string) =>
      post(who, `/connections/${id}/accept`);
    const decline = (who: Who, id: string) =>
      post(who, `/connections/${id}/decline`);
    const remove = (who: Who, id: string) => del(who, `/connections/${id}`);

    interface Lists {
      cadencers: {
        connectionId: string;
        displayName: string;
        handle: string;
      }[];
      incoming: { connectionId: string; displayName: string; handle: string }[];
      outgoing: { connectionId: string; displayName: string; handle: string }[];
    }
    const listOf = async (who: Who): Promise<Lists> =>
      getConnectionsResponseSchema.parse(
        (await get(who, "/connections").expect(200)).body,
      );

    /** The connection rows this account may see (RLS: only the ones it is part of). */
    const rowsOf = (who: Who) =>
      rls.execute(authFor(who), (tx) =>
        tx.connection.findMany({ orderBy: { createdAt: "asc" } }),
      );
    const rowBetween = async (who: Who, other: Who) =>
      (await rowsOf(who)).filter(
        (row) =>
          row.requesterId === ids[other] || row.addresseeId === ids[other],
      );

    /**
     * Runs a statement as `who` inside a transaction that is ALWAYS rolled
     * back, and reports what the database said. Nothing it does stays.
     */
    async function attempt(
      who: Who,
      run: (tx: RlsTransactionClient) => Promise<number>,
    ): Promise<Attempt> {
      let outcome: Attempt = { count: null, error: "did not run" };
      try {
        await rls.execute(authFor(who), async (tx) => {
          try {
            outcome = { count: await run(tx), error: null };
          } catch (error) {
            outcome = {
              count: null,
              error: error instanceof Error ? error.message : String(error),
            };
          }
          throw new RolledBack();
        });
      } catch (error) {
        if (!(error instanceof RolledBack)) throw error;
      }

      return outcome;
    }

    async function wipe(): Promise<void> {
      for (const who of WHO) {
        await rls.execute(authFor(who), async (tx) => {
          // Each account deletes the connections it is part of (the policy lets it).
          await tx.connection.deleteMany({});
          await tx.profile.updateMany({
            where: { id: ids[who] },
            data: { handle: null },
          });
          // Cascades to health, dietary, medications and documents.
          await tx.travelerProfile.deleteMany({ where: { ownerId: ids[who] } });
        });
      }
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(SupabaseJwtVerifier)
        .useValue({
          verify: vi.fn((token: string) => {
            const who = WHO.find((key) => tokens[key] === token);

            return who === undefined
              ? Promise.reject(new Error("Invalid token"))
              : Promise.resolve(claimsFor(who));
          }),
        })
        .compile();

      app = moduleRef.createNestApplication();
      await configureApplication(app as NestExpressApplication);
      rls = app.get(RlsUnitOfWork);
      await wipe();

      for (const who of WHO) {
        await as(
          who,
          request(httpServer(app)).put("/profile").send({
            avatarUrl: null,
            baseCurrency: "EUR",
            displayName: names[who],
            homeIanaZone: "Europe/Paris",
            locale: "fr-FR",
          }),
        ).expect(200);
        await as(
          who,
          request(httpServer(app))
            .post("/travelers")
            .send({
              firstName: names[who].split(" ")[0],
              lastName: who === "b" ? "Guest" : "Owner",
              linkToAuthenticatedAccount: true,
            }),
        ).expect(201);
        await as(
          who,
          request(httpServer(app))
            .put("/profile/handle")
            .send({ handle: handles[who] }),
        ).expect(200);
      }

      // Everything A would never want a Cadencer to read, to be sure of the proof.
      travelerOfA = await rls.execute(authFor("a"), async (tx) => {
        const traveler = await tx.travelerProfile.findFirstOrThrow({
          where: { accountId: ids.a },
        });
        await tx.travelerHealth.create({
          data: {
            mobilityNotes: "uses a wheelchair",
            travelerId: traveler.id,
            wheelchairUser: true,
          },
        });
        await tx.travelerDietary.create({
          data: {
            kind: "ALLERGY",
            label: "peanuts",
            severity: "LIFE_THREATENING",
            travelerId: traveler.id,
          },
        });
        await tx.travelerMedication.create({
          data: {
            dosesPerDay: "2",
            label: "a medication",
            travelerId: traveler.id,
          },
        });
        await tx.travelDocument.create({
          data: {
            issuingCountry: "FR",
            label: "A's passport",
            travelerId: traveler.id,
            type: "PASSPORT",
          },
        });

        return traveler.id;
      });
    }, 120_000);

    afterAll(async () => {
      await wipe();
      await app.close();
    }, 120_000);

    it("starts with nothing: every list is empty for A, B and C", async () => {
      for (const who of WHO) {
        expect(await listOf(who)).toEqual({
          cadencers: [],
          incoming: [],
          outgoing: [],
        });
        expect(await rowsOf(who)).toEqual([]);
      }
    }, 60_000);

    it("lets A ask B by their exact handle, typed loosely: 201, PENDING, B's handle and name", async () => {
      const response = await ask("a", ` @${handles.b.toUpperCase()} `).expect(
        201,
      );

      expect(connectionStateResponseSchema.parse(response.body)).toEqual({
        connectionId: expect.any(String) as string,
        displayName: names.b,
        handle: handles.b,
        status: "PENDING",
      });
      expect(response.headers["cache-control"]).toBe("no-store");
    }, 60_000);

    it("shows B the request as incoming with ONLY a handle and a name, A the same person as outgoing, and C nothing", async () => {
      const [row] = await rowsOf("a");
      const forB = await get("b", "/connections").expect(200);
      const forA = await get("a", "/connections").expect(200);

      expect(forB.body).toEqual({
        cadencers: [],
        incoming: [
          {
            connectionId: row?.id,
            displayName: names.a,
            handle: handles.a,
          },
        ],
        outgoing: [],
      });
      expect(forA.body).toEqual({
        cadencers: [],
        incoming: [],
        outgoing: [
          {
            connectionId: row?.id,
            displayName: names.b,
            handle: handles.b,
          },
        ],
      });
      expect(await listOf("c")).toEqual({
        cadencers: [],
        incoming: [],
        outgoing: [],
      });

      // Nothing else about the other person: no account id, no email.
      for (const body of [forA.body, forB.body]) {
        const text = JSON.stringify(body);
        for (const who of WHO) {
          expect(text).not.toContain(ids[who]);
          expect(text).not.toContain(emailOf(who));
        }
      }
    }, 60_000);

    it("keeps ONE row for the pair, visible to its two parties and to nobody else", async () => {
      expect(await rowsOf("a")).toHaveLength(1);
      expect(await rowsOf("b")).toHaveLength(1);
      expect(await rowsOf("c")).toHaveLength(0);
      expect((await rowsOf("a"))[0]).toMatchObject({
        addresseeId: ids.b,
        requesterId: ids.a,
        respondedAt: null,
        status: "PENDING",
      });
    }, 60_000);

    it("refuses a second request to the same person: 409 REQUEST_ALREADY_SENT", async () => {
      const response = await ask("a", handles.b).expect(409);

      expect(response.body).toMatchObject({
        code: "REQUEST_ALREADY_SENT",
        field: "handle",
      });
      expect(await rowsOf("a")).toHaveLength(1);
    }, 60_000);

    it("does not let C (an outsider) accept, decline or delete A's request, through the API or the database", async () => {
      const [row] = await rowsOf("a");
      const id = row?.id ?? "";

      for (const response of [
        await accept("c", id).expect(404),
        await decline("c", id).expect(404),
        await remove("c", id).expect(404),
      ]) {
        expect(response.body).toEqual({
          code: "CONNECTION_NOT_FOUND",
          error: "Connection not found",
        });
      }

      // Straight at the table, bypassing every filter of the API.
      expect(
        await attempt(
          "c",
          (tx) =>
            tx.$executeRaw`UPDATE public.connections SET status = 'ACCEPTED', responded_at = now() WHERE id = ${id}::uuid`,
        ),
      ).toEqual({ count: 0, error: null });
      expect(
        await attempt(
          "c",
          (tx) =>
            tx.$executeRaw`DELETE FROM public.connections WHERE id = ${id}::uuid`,
        ),
      ).toEqual({ count: 0, error: null });
      expect(
        await attempt("c", async (tx) => {
          const rows = await tx.$queryRaw<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM public.connections`;

          return rows[0]?.n ?? -1;
        }),
      ).toEqual({ count: 0, error: null });

      expect((await rowsOf("a"))[0]?.status).toBe("PENDING");
    }, 60_000);

    it("does not let A (who asked) accept or decline their own request, and B cannot delete it as if it were theirs to cancel", async () => {
      const [row] = await rowsOf("a");
      const id = row?.id ?? "";

      await accept("a", id).expect(404);
      await decline("a", id).expect(404);
      // B's way to refuse is decline, not DELETE.
      await remove("b", id).expect(404);

      expect(await rowsOf("a")).toHaveLength(1);
      expect((await rowsOf("a"))[0]?.status).toBe("PENDING");
    }, 60_000);

    describe("the database itself refuses what the API never tries", () => {
      const insert = (
        who: Who,
        requester: Who,
        addressee: Who,
        status = "PENDING",
      ) =>
        attempt(who, (tx) =>
          status === "PENDING"
            ? tx.$executeRaw`INSERT INTO public.connections (requester_id, addressee_id, status) VALUES (${ids[requester]}::uuid, ${ids[addressee]}::uuid, 'PENDING')`
            : tx.$executeRaw`INSERT INTO public.connections (requester_id, addressee_id, status, responded_at) VALUES (${ids[requester]}::uuid, ${ids[addressee]}::uuid, 'ACCEPTED', now())`,
        );

      it("refuses a row created already ACCEPTED, or asked in someone else's name", async () => {
        expect((await insert("a", "a", "c", "ACCEPTED")).error).toMatch(
          /row-level security/i,
        );
        expect((await insert("a", "b", "a")).error).toMatch(
          /row-level security/i,
        );
        expect((await insert("a", "c", "b")).error).toMatch(
          /row-level security/i,
        );
      }, 60_000);

      it("refuses a PENDING row that already carries a response time", async () => {
        const result = await attempt(
          "a",
          (tx) =>
            tx.$executeRaw`INSERT INTO public.connections (requester_id, addressee_id, status, responded_at) VALUES (${ids.a}::uuid, ${ids.c}::uuid, 'PENDING', now())`,
        );

        expect(result.error).toMatch(/row-level security|response_time_check/i);
      }, 60_000);

      it("refuses a connection with oneself", async () => {
        expect((await insert("a", "a", "a")).error).toMatch(
          /connections_not_self_check/,
        );
      }, 60_000);

      it("refuses a second row for the pair, in either direction (23505: unique violation)", async () => {
        // Prisma's raw-query error carries the SQLSTATE but not the index name
        // for a unique violation; the mutation check (no index, the second row
        // is accepted) shows which index is doing it.
        expect((await insert("a", "a", "b")).error).toMatch(/Code: `23505`/);
        // B is a party, so B may try the reverse direction: same pair, same refusal.
        expect((await insert("b", "b", "a")).error).toMatch(/Code: `23505`/);
      }, 60_000);

      it("reaches the service as UniqueConstraintViolationError, which is what makes it retry a lost race", async () => {
        const repository = app.get<IConnectionRepository>(
          CONNECTION_REPOSITORY,
        );

        for (const [who, other] of [
          ["a", "b"],
          ["b", "a"],
        ] as const) {
          await expect(
            rls.execute(authFor(who), (tx) =>
              repository.create(tx, ids[who], ids[other]),
            ),
          ).rejects.toBeInstanceOf(UniqueConstraintViolationError);
        }
        expect(await rowsOf("a")).toHaveLength(1);
      }, 60_000);

      it("lets only the ADDRESSEE accept, and only by setting status and response time together", async () => {
        const id = (await rowsOf("a"))[0]?.id ?? "";

        // The requester sees the row but the policy gives them nothing to update.
        expect(
          await attempt(
            "a",
            (tx) =>
              tx.$executeRaw`UPDATE public.connections SET status = 'ACCEPTED', responded_at = now() WHERE id = ${id}::uuid`,
          ),
        ).toEqual({ count: 0, error: null });

        // The addressee may (a control: the policy is not simply refusing everything)...
        expect(
          await attempt(
            "b",
            (tx) =>
              tx.$executeRaw`UPDATE public.connections SET status = 'ACCEPTED', responded_at = now() WHERE id = ${id}::uuid`,
          ),
        ).toEqual({ count: 1, error: null });

        // ...but not without a response time (the table's own CHECK).
        expect(
          (
            await attempt(
              "b",
              (tx) =>
                tx.$executeRaw`UPDATE public.connections SET status = 'ACCEPTED' WHERE id = ${id}::uuid`,
            )
          ).error,
        ).toMatch(/connections_response_time_check/);

        expect((await rowsOf("a"))[0]?.status).toBe("PENDING");
      }, 60_000);

      it("cannot change who asked or whom, or any column but status and response time", async () => {
        const id = (await rowsOf("a"))[0]?.id ?? "";

        for (const column of [
          "requester_id",
          "addressee_id",
          "created_at",
          "id",
        ]) {
          const sql =
            column === "created_at"
              ? `UPDATE public.connections SET created_at = now() WHERE id = '${id}'::uuid`
              : column === "id"
                ? `UPDATE public.connections SET id = gen_random_uuid() WHERE id = '${id}'::uuid`
                : `UPDATE public.connections SET ${column} = '${ids.c}'::uuid WHERE id = '${id}'::uuid`;
          const result = await attempt("b", (tx) => tx.$executeRawUnsafe(sql));

          expect(result.error, column).toMatch(/permission denied/i);
        }
      }, 60_000);

      it("lets either party delete the row, and nobody else (controls rolled back)", async () => {
        const id = (await rowsOf("a"))[0]?.id ?? "";

        for (const who of ["a", "b"] as const) {
          expect(
            await attempt(
              who,
              (tx) =>
                tx.$executeRaw`DELETE FROM public.connections WHERE id = ${id}::uuid`,
            ),
          ).toEqual({ count: 1, error: null });
        }
        expect(
          await attempt(
            "c",
            (tx) =>
              tx.$executeRaw`DELETE FROM public.connections WHERE id = ${id}::uuid`,
          ),
        ).toEqual({ count: 0, error: null });
        expect(await rowsOf("a")).toHaveLength(1);
      }, 60_000);

      it("gives no other role anything on the table (anon and authenticated hold no privilege)", async () => {
        const privileges = await rls.execute(
          authFor("a"),
          (tx) =>
            tx.$queryRaw<
              { anon: boolean; authenticated: boolean; public_role: boolean }[]
            >`SELECT has_table_privilege('anon', 'public.connections', 'SELECT, INSERT, UPDATE, DELETE') AS anon,
                   has_table_privilege('authenticated', 'public.connections', 'SELECT, INSERT, UPDATE, DELETE') AS authenticated,
                   has_table_privilege('public', 'public.connections', 'SELECT, INSERT, UPDATE, DELETE') AS public_role`,
        );

        expect(privileges[0]).toEqual({
          anon: false,
          authenticated: false,
          public_role: false,
        });
      }, 60_000);
    });

    it("lets B accept: 200 ACCEPTED, both see each other as Cadencers, C sees nothing, and a second accept is 404", async () => {
      const [row] = await rowsOf("a");
      const response = await accept("b", row?.id ?? "").expect(200);

      expect(connectionStateResponseSchema.parse(response.body)).toEqual({
        connectionId: row?.id,
        displayName: names.a,
        handle: handles.a,
        status: "ACCEPTED",
      });
      expect(await listOf("a")).toEqual({
        cadencers: [
          { connectionId: row?.id, displayName: names.b, handle: handles.b },
        ],
        incoming: [],
        outgoing: [],
      });
      expect(await listOf("b")).toEqual({
        cadencers: [
          { connectionId: row?.id, displayName: names.a, handle: handles.a },
        ],
        incoming: [],
        outgoing: [],
      });
      expect(await listOf("c")).toEqual({
        cadencers: [],
        incoming: [],
        outgoing: [],
      });
      expect((await rowsOf("a"))[0]).toMatchObject({
        addresseeId: ids.b,
        requesterId: ids.a,
        status: "ACCEPTED",
      });
      expect((await rowsOf("a"))[0]?.respondedAt).not.toBeNull();

      await accept("b", row?.id ?? "").expect(404);
    }, 60_000);

    it("refuses a new request between two Cadencers, from either side: 409 ALREADY_CONNECTED", async () => {
      expect((await ask("a", handles.b).expect(409)).body).toMatchObject({
        code: "ALREADY_CONNECTED",
      });
      expect((await ask("b", handles.a).expect(409)).body).toMatchObject({
        code: "ALREADY_CONNECTED",
      });
      expect(await rowsOf("a")).toHaveLength(1);
    }, 60_000);

    it("does not let anyone decline an accepted connection, and an outsider cannot remove it", async () => {
      const id = (await rowsOf("a"))[0]?.id ?? "";

      await decline("b", id).expect(404);
      await decline("a", id).expect(404);
      await remove("c", id).expect(404);

      expect((await rowsOf("a"))[0]?.status).toBe("ACCEPTED");
    }, 60_000);

    describe("being Cadencers opens NOTHING else", () => {
      const counts = (who: Who) =>
        rls.execute(authFor(who), async (tx) => ({
          documentsOfA: await tx.travelDocument.count({
            where: { travelerId: travelerOfA },
          }),
          familyLinksOfA: await tx.familyLink.count({
            where: {
              OR: [
                { fromTravelerId: travelerOfA },
                { toTravelerId: travelerOfA },
              ],
            },
          }),
          healthOfA: await tx.travelerHealth.count({
            where: { travelerId: travelerOfA },
          }),
          medicationsOfA: await tx.travelerMedication.count({
            where: { travelerId: travelerOfA },
          }),
          dietaryOfA: await tx.travelerDietary.count({
            where: { travelerId: travelerOfA },
          }),
          profileOfA: await tx.profile.count({ where: { id: ids.a } }),
          travelerOfA: await tx.travelerProfile.count({
            where: { id: travelerOfA },
          }),
          travelersOwnedByA: await tx.travelerProfile.count({
            where: { ownerId: ids.a },
          }),
          // And the tables as a whole, with no filter at all.
          allDocuments: await tx.travelDocument.count(),
          allHealth: await tx.travelerHealth.count(),
          allDietary: await tx.travelerDietary.count(),
          allMedications: await tx.travelerMedication.count(),
        }));

      it("controls: A reads their own sensitive rows through the same queries", async () => {
        expect(await counts("a")).toEqual({
          allDietary: 1,
          allDocuments: 1,
          allHealth: 1,
          allMedications: 1,
          dietaryOfA: 1,
          documentsOfA: 1,
          familyLinksOfA: 0,
          healthOfA: 1,
          medicationsOfA: 1,
          profileOfA: 1,
          travelerOfA: 1,
          travelersOwnedByA: 1,
        });
      }, 60_000);

      it("gives B no access to A's traveler, health, dietary, medication or documents, nor to A's profile", async () => {
        // A and B ARE Cadencers (accepted above); B sees none of it.
        expect((await rowsOf("b"))[0]?.status).toBe("ACCEPTED");

        expect(await counts("b")).toEqual({
          allDietary: 0,
          allDocuments: 0,
          allHealth: 0,
          allMedications: 0,
          dietaryOfA: 0,
          documentsOfA: 0,
          familyLinksOfA: 0,
          healthOfA: 0,
          medicationsOfA: 0,
          profileOfA: 0,
          travelerOfA: 0,
          travelersOwnedByA: 0,
        });
      }, 60_000);

      it("gives B no access through the API either: A's traveler is a 404 and absent from B's list", async () => {
        const one = await get("b", `/travelers/${travelerOfA}`).expect(404);
        expect(one.body).toMatchObject({ code: "TRAVELER_NOT_FOUND" });

        const mine = await get("b", "/travelers").expect(200);
        const listed = (mine.body as { id: string }[]).map((t) => t.id);
        expect(listed).not.toContain(travelerOfA);
        expect(listed).toHaveLength(1);
      }, 60_000);
    });

    it("shows the same name as the exact lookup: the chosen name, else 'Bea G.' when it is blank", async () => {
      const lookupName = async (): Promise<string> =>
        (
          (await get("a", `/people/by-handle/${handles.b}`).expect(200))
            .body as { displayName: string }
        ).displayName;
      const listedName = async (): Promise<string | undefined> =>
        (await listOf("a")).cadencers[0]?.displayName;

      expect(await listedName()).toBe(names.b);
      expect(await lookupName()).toBe(names.b);

      await rls.execute(authFor("b"), (tx) =>
        tx.profile.updateMany({
          where: { id: ids.b },
          data: { displayName: "   " },
        }),
      );
      try {
        // The traveler's first name and the initial of the last: never the full name.
        expect(await listedName()).toBe("Bea G.");
        expect(await lookupName()).toBe("Bea G.");
      } finally {
        await rls.execute(authFor("b"), (tx) =>
          tx.profile.updateMany({
            where: { id: ids.b },
            data: { displayName: names.b },
          }),
        );
      }
      expect(await listedName()).toBe(names.b);
    }, 60_000);

    it("hides a connection whose other party has no handle, and refuses a request from someone with none", async () => {
      await rls.execute(authFor("b"), (tx) =>
        tx.profile.updateMany({ where: { id: ids.b }, data: { handle: null } }),
      );
      try {
        // A's list no longer shows B (the handle would be null), the row stays.
        expect(await listOf("a")).toEqual({
          cadencers: [],
          incoming: [],
          outgoing: [],
        });
        expect(await rowsOf("a")).toHaveLength(1);

        // B, with no handle of their own, cannot ask anyone: whoever it is.
        for (const target of [handles.c, "nobody_here_at_all"]) {
          expect((await ask("b", target).expect(409)).body).toMatchObject({
            code: "HANDLE_REQUIRED",
          });
        }
      } finally {
        await rls.execute(authFor("b"), (tx) =>
          tx.profile.updateMany({
            where: { id: ids.b },
            data: { handle: handles.b },
          }),
        );
      }
      expect((await listOf("a")).cadencers).toHaveLength(1);
    }, 60_000);

    it("answers a malformed, reserved or unknown handle with the same 404, and one's own handle with 422", async () => {
      for (const handle of ["admin", "no spaces", "ab", "hosted_conn_zz"]) {
        expect((await ask("a", handle).expect(404)).body).toEqual({
          code: "HANDLE_NOT_FOUND",
          error: "Handle not found",
        });
      }
      expect((await ask("a", handles.a).expect(422)).body).toMatchObject({
        code: "CANNOT_CONNECT_SELF",
        field: "handle",
      });
    }, 60_000);

    it("the two narrow functions: exact handle only, own connections only, nothing without an identity", async () => {
      const inside = <T>(
        who: Who,
        run: (tx: RlsTransactionClient) => Promise<T>,
      ): Promise<T> => rls.execute(authFor(who), run);

      // The id behind an exact handle, for a signed-in caller.
      const target = (who: Who, handle: string) =>
        inside(who, async (tx) => {
          const rows = await tx.$queryRaw<
            { id: string | null }[]
          >`SELECT private.connection_target_by_handle(${handle}) AS id`;

          return rows[0]?.id ?? null;
        });
      expect(await target("c", handles.a)).toBe(ids.a);
      for (const guess of [
        "hosted_conn_",
        "hosted_conn_%",
        "hosted_conn__",
        "hosted_conn",
        "hosted_conn_a_",
        "HOSTED_CONN_A",
        " hosted_conn_a",
        "",
      ]) {
        expect(await target("c", guess), JSON.stringify(guess)).toBeNull();
      }

      // Only one's own connections come back, with exactly these columns.
      const mine = await inside(
        "a",
        (tx) =>
          tx.$queryRaw<
            Record<string, unknown>[]
          >`SELECT * FROM private.my_connections()`,
      );
      expect(mine).toHaveLength(1);
      expect(Object.keys(mine[0] ?? {}).sort()).toEqual([
        "connection_id",
        "created_at",
        "display_name",
        "handle",
        "is_requester",
        "status",
      ]);
      expect(
        await inside(
          "c",
          (tx) =>
            tx.$queryRaw<unknown[]>`SELECT * FROM private.my_connections()`,
        ),
      ).toEqual([]);

      // With no identity at all, nothing: no id, no row.
      const anonymous = await rls.execute(authFor("a"), async (tx) => {
        await tx.$queryRaw`SELECT set_config('request.jwt.claims', '', TRUE)`;

        return {
          id: (
            await tx.$queryRaw<
              { id: string | null }[]
            >`SELECT private.connection_target_by_handle(${handles.a}) AS id`
          )[0]?.id,
          rows: await tx.$queryRaw<
            unknown[]
          >`SELECT * FROM private.my_connections()`,
        };
      });
      expect(anonymous).toEqual({ id: null, rows: [] });

      // Only the runtime role may call them.
      const privileges = await inside(
        "a",
        (tx) =>
          tx.$queryRaw<
            { authenticated: boolean; anon: boolean; runtime: boolean }[]
          >`SELECT has_function_privilege('authenticated', 'private.my_connections()', 'EXECUTE')
                   OR has_function_privilege('authenticated', 'private.connection_target_by_handle(text)', 'EXECUTE') AS authenticated,
                 has_function_privilege('anon', 'private.my_connections()', 'EXECUTE')
                   OR has_function_privilege('anon', 'private.connection_target_by_handle(text)', 'EXECUTE') AS anon,
                 has_function_privilege('rls_client', 'private.my_connections()', 'EXECUTE')
                   AND has_function_privilege('rls_client', 'private.connection_target_by_handle(text)', 'EXECUTE') AS runtime`,
      );
      expect(privileges[0]).toEqual({
        anon: false,
        authenticated: false,
        runtime: true,
      });
    }, 60_000);

    it("deletes a declined request, lets it be asked again, and lets the asker cancel", async () => {
      const sent = await ask("c", handles.b).expect(201);
      const id = (sent.body as { connectionId: string }).connectionId;

      expect((await listOf("b")).incoming).toEqual([
        { connectionId: id, displayName: names.c, handle: handles.c },
      ]);
      expect((await listOf("c")).outgoing).toHaveLength(1);

      const declined = await decline("b", id).expect(200);
      expect(declined.body).toEqual({ deleted: true });
      // Deleted for good: neither side has a row, B's list has only A.
      expect(await rowBetween("b", "c")).toEqual([]);
      expect(await rowBetween("c", "b")).toEqual([]);
      expect((await listOf("b")).incoming).toEqual([]);
      expect((await listOf("c")).outgoing).toEqual([]);

      // It can be asked again, and the asker can take it back.
      const again = await ask("c", handles.b).expect(201);
      const againId = (again.body as { connectionId: string }).connectionId;
      expect(againId).not.toBe(id);
      expect((await remove("c", againId).expect(200)).body).toEqual({
        deleted: true,
      });
      expect(await rowBetween("b", "c")).toEqual([]);
      expect((await listOf("b")).incoming).toEqual([]);
    }, 90_000);

    it("turns two crossing requests into ONE connection, which either side can remove", async () => {
      await ask("a", handles.c).expect(201);
      const crossing = await ask("c", handles.a).expect(201);

      expect(crossing.body).toMatchObject({
        displayName: names.a,
        handle: handles.a,
        status: "ACCEPTED",
      });
      const between = await rowBetween("a", "c");
      expect(between).toHaveLength(1);
      expect(between[0]).toMatchObject({
        requesterId: ids.a,
        addresseeId: ids.c,
        status: "ACCEPTED",
      });
      expect((await listOf("a")).cadencers.map((p) => p.handle).sort()).toEqual(
        [handles.b, handles.c].sort(),
      );
      expect((await listOf("c")).cadencers.map((p) => p.handle)).toEqual([
        handles.a,
      ]);

      // C, who only ACCEPTED, may remove it just as well as A.
      await remove("c", between[0]?.id ?? "").expect(200);
      expect(await rowBetween("a", "c")).toEqual([]);
      expect((await listOf("a")).cadencers.map((p) => p.handle)).toEqual([
        handles.b,
      ]);
    }, 90_000);

    it("still ends as ONE accepted connection when the two requests are made at the very same instant", async () => {
      const service = app.get(ConnectionService);

      const outcomes = await Promise.all([
        service.request(authFor("a"), handles.c),
        service.request(authFor("c"), handles.a),
      ]);

      const between = await rowBetween("a", "c");
      expect(between).toHaveLength(1);
      expect(between[0]?.status).toBe("ACCEPTED");
      // At least one of the two saw the other's request and accepted it.
      expect(outcomes.map((o) => o.status)).toContain("ACCEPTED");
      expect((await listOf("a")).cadencers.map((p) => p.handle)).toContain(
        handles.c,
      );

      await remove("a", between[0]?.id ?? "").expect(200);
      expect(await rowBetween("a", "c")).toEqual([]);
    }, 90_000);

    it("lets the one who accepted remove the connection too, after which they can connect again", async () => {
      const [row] = await rowBetween("b", "a");
      await remove("b", row?.id ?? "").expect(200);

      expect(await rowBetween("a", "b")).toEqual([]);
      expect(await listOf("a")).toEqual({
        cadencers: [],
        incoming: [],
        outgoing: [],
      });

      const again = await ask("b", handles.a).expect(201);
      expect(again.body).toMatchObject({ status: "PENDING" });
      expect((await listOf("a")).incoming.map((p) => p.handle)).toEqual([
        handles.b,
      ]);
      const id = (again.body as { connectionId: string }).connectionId;
      await decline("a", id).expect(200);
      expect(await rowBetween("a", "b")).toEqual([]);
    }, 90_000);
  },
);
