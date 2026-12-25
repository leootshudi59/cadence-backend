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
import { personByHandleResponseSchema } from "../dtos/people";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";

/*
 * Hosted proof of handles and the exact lookup (step 54), with three fixed
 * accounts wiped before and after, through the real API and `rls_client`:
 *
 *   A and B each have a linked traveler; C has none.
 *   - A sets a handle; B finds A only by the exact handle and sees only the
 *     handle and a name; B still cannot read A's profile directly;
 *   - B setting A's handle gets 409; A changing handle frees the old one, which
 *     B can then take;
 *   - the database itself refuses a handle that is not lowercase 3-20 a-z0-9_.
 */

const ids = {
  a: "98400000-0000-4000-8000-000000000001",
  b: "98400000-0000-4000-8000-000000000002",
  c: "98400000-0000-4000-8000-000000000003",
} as const;
type Who = keyof typeof ids;
const tokens: Record<Who, string> = {
  a: "handles-integration-token-a",
  b: "handles-integration-token-b",
  c: "handles-integration-token-c",
};

const FIRST_HANDLE = "hosted_a_x1";
const SECOND_HANDLE = "hosted_a_x2";

function claimsFor(who: Who): VerifiedSupabaseClaims {
  return {
    aud: "authenticated",
    email: `handles-${who}@seed.cadence.local`,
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

describe.skipIf(!hasRlsRuntimeEnvironment())(
  "Nest hosted handles and exact lookup through rls_client",
  () => {
    let app: INestApplication;
    let rls: RlsUnitOfWork;

    const as = (who: Who, test: request.Test) =>
      test.set("Authorization", `Bearer ${tokens[who]}`);
    const get = (who: Who, path: string) =>
      as(who, request(httpServer(app)).get(path));
    const put = (who: Who, path: string, body: object) =>
      as(who, request(httpServer(app)).put(path)).send(body);
    const lookup = (who: Who, handle: string) =>
      get(who, `/people/by-handle/${encodeURIComponent(handle)}`);

    /** What the account's own profile row says (the account reads only its own). */
    const ownHandle = (who: Who) =>
      rls.execute(authFor(who), async (tx) => {
        const row = await tx.profile.findUnique({ where: { id: ids[who] } });

        return row?.handle ?? null;
      });

    async function wipe(): Promise<void> {
      for (const who of Object.keys(ids) as Who[]) {
        await rls.execute(authFor(who), async (tx) => {
          // Frees every handle these accounts held (rls_client may update it).
          await tx.profile.updateMany({
            where: { id: ids[who] },
            data: { handle: null },
          });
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
            const who = (Object.keys(tokens) as Who[]).find(
              (key) => tokens[key] === token,
            );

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

      const displayNames: Record<Who, string> = {
        a: "Ada Hosted",
        b: "Bea Hosted",
        c: "Cleo Hosted",
      };
      for (const who of Object.keys(ids) as Who[]) {
        await put(who, "/profile", {
          avatarUrl: null,
          baseCurrency: "EUR",
          displayName: displayNames[who],
          homeIanaZone: "Europe/Paris",
          locale: "fr-FR",
        }).expect(200);
      }

      // A and B have a traveler of their own; C deliberately has none.
      await as(
        "a",
        request(httpServer(app)).post("/travelers").send({
          firstName: "Ada",
          lastName: "Owner",
          linkToAuthenticatedAccount: true,
        }),
      ).expect(201);
      await as(
        "b",
        request(httpServer(app)).post("/travelers").send({
          firstName: "Bea",
          lastName: "Guest",
          linkToAuthenticatedAccount: true,
        }),
      ).expect(201);
    }, 90_000);

    afterAll(async () => {
      await wipe();
      await app.close();
    }, 90_000);

    it("starts with no handle: GET /profile shows null", async () => {
      const response = await get("a", "/profile").expect(200);

      expect(response.body).toMatchObject({ handle: null });
    }, 60_000);

    it("lets A set a handle, normalized (trimmed, no @, lowercase), and shows it", async () => {
      const response = await put("a", "/profile/handle", {
        handle: `@${FIRST_HANDLE.toUpperCase()} `,
      }).expect(200);

      expect(response.body).toMatchObject({ handle: FIRST_HANDLE });
      expect((await get("a", "/profile").expect(200)).body).toMatchObject({
        handle: FIRST_HANDLE,
      });
      expect(await ownHandle("a")).toBe(FIRST_HANDLE);
    }, 60_000);

    it("lets B find A by the exact handle and shows only the handle, a name and isSelf", async () => {
      const response = await lookup("b", FIRST_HANDLE).expect(200);

      expect(Object.keys(response.body as object).sort()).toEqual([
        "displayName",
        "handle",
        "isSelf",
      ]);
      expect(personByHandleResponseSchema.parse(response.body)).toEqual({
        handle: FIRST_HANDLE,
        displayName: "Ada Hosted",
        isSelf: false,
      });
      // Typed the way people type it, it is the same person.
      const typed = await lookup("b", `@${FIRST_HANDLE.toUpperCase()} `).expect(
        200,
      );
      expect(typed.body).toMatchObject({ handle: FIRST_HANDLE });
    }, 60_000);

    it("tells A that their own handle is theirs", async () => {
      const response = await lookup("a", FIRST_HANDLE).expect(200);

      expect(response.body).toMatchObject({ isSelf: true });
    }, 60_000);

    it("finds nothing for a prefix, an extension, a near miss or a SQL wildcard", async () => {
      for (const guess of [
        "hosted_a_x", // a prefix
        "hosted_a_x11", // an extension
        "hosted_a_y1", // a near miss
        "hosted_a_x_", // `_` is a single-character wildcard in LIKE
        "hosted_a__1", // so is this
        "hosted%", // `%` is a wildcard in LIKE (and not a valid handle)
        "hosted_a_x1%",
        "xhosted_a_x1",
      ]) {
        const response = await lookup("b", guess);
        expect(response.status, guess).toBe(404);
        expect(response.body, guess).toEqual({
          error: "Handle not found",
          code: "HANDLE_NOT_FOUND",
        });
      }
    }, 120_000);

    it("keeps the database function exact and narrow, called directly through rls_client", async () => {
      const call = (who: Who, handle: string) =>
        rls.execute(
          authFor(who),
          (tx) =>
            tx.$queryRaw<Record<string, unknown>[]>`
            SELECT * FROM private.find_person_by_handle(${handle})`,
        );

      // Exact equality: patterns match nothing.
      for (const pattern of ["hosted_a_%", "hosted_a_x_", "%", "_%", ""]) {
        expect(await call("b", pattern), pattern).toEqual([]);
      }

      // Exactly three columns, and no identifier among them.
      const rows = await call("b", FIRST_HANDLE);
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
        "display_name",
        "handle",
        "is_self",
      ]);

      // Without a signed-in identity the function returns nothing at all.
      const anonymous = await rls.execute(authFor("a"), async (tx) => {
        await tx.$queryRaw`SELECT set_config('request.jwt.claims', '', true)`;

        return tx.$queryRaw<unknown[]>`
          SELECT * FROM private.find_person_by_handle(${FIRST_HANDLE})`;
      });
      expect(anonymous).toEqual([]);
    }, 60_000);

    it("still lets B read nothing of A's profile directly", async () => {
      const seen = await rls.execute(authFor("b"), async (tx) => ({
        everything: await tx.profile.findMany({ select: { id: true } }),
        byId: await tx.profile.findUnique({ where: { id: ids.a } }),
        byHandle: await tx.profile.findFirst({
          where: { handle: FIRST_HANDLE },
        }),
        byPrefix: await tx.profile.findMany({
          where: { handle: { startsWith: "hosted_a" } },
        }),
        count: await tx.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS n FROM public.profiles WHERE handle = ${FIRST_HANDLE}`,
      }));

      expect(seen.everything).toEqual([{ id: ids.b }]);
      expect(seen.byId).toBeNull();
      expect(seen.byHandle).toBeNull();
      expect(seen.byPrefix).toEqual([]);
      expect(Number(seen.count[0]?.n)).toBe(0);
    }, 60_000);

    it("refuses B A's handle with 409 HANDLE_TAKEN, whatever the case, and keeps B's own", async () => {
      for (const typed of [FIRST_HANDLE, `@${FIRST_HANDLE.toUpperCase()}`]) {
        const response = await put("b", "/profile/handle", {
          handle: typed,
        }).expect(409);

        expect(response.body).toMatchObject({
          code: "HANDLE_TAKEN",
          field: "handle",
        });
      }
      expect(await ownHandle("b")).toBeNull();
      // ...and A still holds it.
      expect(await ownHandle("a")).toBe(FIRST_HANDLE);
    }, 60_000);

    it("refuses what is not a handle, with the code and field, writing nothing", async () => {
      for (const [handle, code] of [
        ["ab", "HANDLE_INVALID"],
        ["le-o", "HANDLE_INVALID"],
        ["a".repeat(21), "HANDLE_INVALID"],
        ["Admin", "HANDLE_RESERVED"],
        ["@support", "HANDLE_RESERVED"],
      ] as const) {
        const response = await put("b", "/profile/handle", { handle }).expect(
          400,
        );

        expect(response.body, handle).toMatchObject({ code, field: "handle" });
      }
      expect(await ownHandle("b")).toBeNull();
    }, 120_000);

    it("lets A set the handle they already have (nothing changes)", async () => {
      const response = await put("a", "/profile/handle", {
        handle: FIRST_HANDLE,
      }).expect(200);

      expect(response.body).toMatchObject({ handle: FIRST_HANDLE });
    }, 60_000);

    it("keeps the handle when the profile is replaced by PUT /profile", async () => {
      await put("a", "/profile", {
        avatarUrl: null,
        baseCurrency: "EUR",
        displayName: "Ada Hosted",
        homeIanaZone: "Europe/Paris",
        locale: "fr-FR",
      }).expect(200);

      expect(await ownHandle("a")).toBe(FIRST_HANDLE);
    }, 60_000);

    it("frees the old handle when A changes it, and B can then take it", async () => {
      await put("a", "/profile/handle", { handle: SECOND_HANDLE }).expect(200);

      // The old handle finds nobody; the new one finds A.
      expect((await lookup("b", FIRST_HANDLE)).status).toBe(404);
      expect((await lookup("b", SECOND_HANDLE).expect(200)).body).toMatchObject(
        {
          displayName: "Ada Hosted",
        },
      );

      // B takes the freed handle at once.
      const taken = await put("b", "/profile/handle", {
        handle: FIRST_HANDLE,
      }).expect(200);
      expect(taken.body).toMatchObject({ handle: FIRST_HANDLE });
      expect(await ownHandle("b")).toBe(FIRST_HANDLE);

      // ...and now the old handle finds B, and A cannot take it back.
      const found = await lookup("a", FIRST_HANDLE).expect(200);
      expect(found.body).toEqual({
        handle: FIRST_HANDLE,
        displayName: "Bea Hosted",
        isSelf: false,
      });
      await put("a", "/profile/handle", { handle: FIRST_HANDLE }).expect(409);
    }, 120_000);

    it("shows the profile's display name when it has one, trimmed, and only 'Marie D.' otherwise", async () => {
      const setDisplayName = (who: Who, displayName: string) =>
        rls.execute(authFor(who), (tx) =>
          tx.profile.updateMany({
            where: { id: ids[who] },
            data: { displayName },
          }),
        );

      // A display name with stray spaces is shown trimmed.
      await setDisplayName("b", "  Bea H  ");
      expect((await lookup("a", FIRST_HANDLE).expect(200)).body).toMatchObject({
        displayName: "Bea H",
      });

      // A blank one falls back to the first name and the initial of the last:
      // the full name ("Bea Guest") is never shown.
      await setDisplayName("b", "   ");
      const fallback = await lookup("a", FIRST_HANDLE).expect(200);
      expect(fallback.body).toMatchObject({ displayName: "Bea G." });
      expect(JSON.stringify(fallback.body)).not.toContain("Guest");

      await setDisplayName("b", "Bea Hosted");
    }, 120_000);

    it("needs a traveler of its own: C cannot set a handle, and is never found", async () => {
      const refused = await put("c", "/profile/handle", {
        handle: "hosted_c_x1",
      }).expect(409);

      expect(refused.body).toMatchObject({ code: "TRAVELER_REQUIRED" });
      expect(await ownHandle("c")).toBeNull();

      // Even a handle written straight into C's own row finds nobody: the
      // lookup only answers for an account that has a linked traveler.
      await rls.execute(authFor("c"), (tx) =>
        tx.profile.updateMany({
          where: { id: ids.c },
          data: { handle: "hosted_c_x1" },
        }),
      );
      expect((await lookup("a", "hosted_c_x1")).status).toBe(404);
      await rls.execute(authFor("c"), (tx) =>
        tx.profile.updateMany({
          where: { id: ids.c },
          data: { handle: null },
        }),
      );
    }, 120_000);

    it("lets the database itself refuse a handle that is not lowercase 3-20 characters of a-z, 0-9, _", async () => {
      for (const bad of [
        "Hosted_A_X9",
        "ab",
        "a".repeat(21),
        "has space",
        "é_é_é",
      ]) {
        await expect(
          rls.execute(authFor("c"), (tx) =>
            tx.profile.updateMany({
              where: { id: ids.c },
              data: { handle: bad },
            }),
          ),
          bad,
        ).rejects.toThrow(/profiles_handle_format_check|check constraint/i);
      }
      expect(await ownHandle("c")).toBeNull();
    }, 120_000);

    it("lets the database refuse a second holder of the same handle", async () => {
      await expect(
        rls.execute(authFor("c"), (tx) =>
          tx.profile.updateMany({
            where: { id: ids.c },
            data: { handle: FIRST_HANDLE },
          }),
        ),
      ).rejects.toThrow(/unique|profiles_handle_key/i);
      expect(await ownHandle("c")).toBeNull();
    }, 60_000);

    it("lets an account change only its OWN handle", async () => {
      // RLS: another account's row is invisible to the update, so nothing changes.
      const result = await rls.execute(authFor("c"), (tx) =>
        tx.profile.updateMany({
          where: { id: ids.a },
          data: { handle: "hosted_hijack" },
        }),
      );

      expect(result.count).toBe(0);
      expect(await ownHandle("a")).toBe(SECOND_HANDLE);
    }, 60_000);
  },
);
