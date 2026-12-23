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
import { PARTICIPANT_REPOSITORY } from "../constants/repository-tokens.constants";
import { createTravelerResponseSchema } from "../dtos/traveler";
import { createTripResponseSchema } from "../dtos/trip";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import { PrismaParticipantRepository } from "../repositories/prisma/prisma-participant.repository";
import { PrismaTripRepository } from "../repositories/prisma/prisma-trip.repository";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import { utcNowStoredDate } from "../domain/time";
import {
  acceptInvitationAsInvitee,
  closePrivilegedFixture,
} from "./testing/privileged-fixture";

/*
 * Hosted proof of the trip API gaps (step 51), through rls_client, on four fixed
 * accounts that are wiped before and after:
 *   A owns the trips and has a linked traveler ("Ada Owner");
 *   B is an ACCEPTED participant ("Bea Guest");
 *   C is only INVITED (pending) ("Cleo Pending");
 *   E has no traveler and is on no trip.
 * Each account keeps its `profiles` row afterwards, like the other hosted suites.
 */

const ids = {
  a: "98100000-0000-4000-8000-000000000001",
  b: "98100000-0000-4000-8000-000000000002",
  c: "98100000-0000-4000-8000-000000000003",
  e: "98100000-0000-4000-8000-000000000005",
} as const;
type Who = keyof typeof ids;

const tokens: Record<Who, string> = {
  a: "trips-integration-token-a",
  b: "trips-integration-token-b",
  c: "trips-integration-token-c",
  e: "trips-integration-token-e",
};

function claimsFor(who: Who): VerifiedSupabaseClaims {
  return {
    aud: "authenticated",
    email: `trips-${who}@seed.cadence.local`,
    exp: 4_102_444_800,
    iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
    role: "authenticated",
    sub: ids[who],
  };
}

function authFor(who: Who, travelerProfileId: string | null): RequestAuth {
  return {
    accountId: ids[who],
    claims: claimsFor(who),
    travelerProfileId,
    userId: ids[who],
  };
}

const names = {
  a: { firstName: "Ada", lastName: "Owner" },
  b: { firstName: "Bea", lastName: "Guest" },
  c: { firstName: "Cleo", lastName: "Pending" },
} as const;

function verifier() {
  return {
    verify: vi.fn((token: string) => {
      const who = (Object.keys(tokens) as Who[]).find(
        (key) => tokens[key] === token,
      );

      return who === undefined
        ? Promise.reject(new Error("Invalid token"))
        : Promise.resolve(claimsFor(who));
    }),
  };
}

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

const NAME_FUNCTION_KEYS = ["display_name", "participant_id"];

describe.skipIf(!hasRlsRuntimeEnvironment())(
  "Nest hosted trip API gaps through rls_client",
  () => {
    let app: INestApplication;
    let rls: RlsUnitOfWork;
    const traveler: Partial<Record<Who, string>> = {};
    let tripId: string;

    const as = (who: Who, test: request.Test): request.Test =>
      test.set("Authorization", `Bearer ${tokens[who]}`);
    const get = (who: Who, path: string) =>
      as(who, request(httpServer(app)).get(path));
    const post = (who: Who, path: string, body: object) =>
      as(who, request(httpServer(app)).post(path)).send(body);
    const patch = (who: Who, path: string, body: object) =>
      as(who, request(httpServer(app)).patch(path)).send(body);

    const tripBody = (title: string, destination: object) => ({
      title,
      destination,
      startDate: "2027-06-01",
      endDate: "2027-06-08",
      status: "planned",
    });

    /** The caller's own RLS view of its trips, counted by title. */
    async function countTrips(who: Who, title?: string): Promise<number> {
      return rls.execute(authFor(who, traveler[who] ?? null), (tx) =>
        tx.trip.count({
          where: { ownerId: ids[who], ...(title ? { title } : {}) },
        }),
      );
    }

    async function wipe(): Promise<void> {
      for (const who of Object.keys(ids) as Who[]) {
        await rls.execute(authFor(who, null), async (tx) => {
          await tx.trip.deleteMany({ where: { ownerId: ids[who] } });
          await tx.travelerProfile.deleteMany({ where: { ownerId: ids[who] } });
        });
      }
    }

    /** The SQL function, called directly as one account, to see exactly what it returns. */
    async function namesSeenBy(who: Who, tripIds: string[]) {
      return rls.execute(
        authFor(who, traveler[who] ?? null),
        (tx) =>
          tx.$queryRaw<{ display_name: string; participant_id: string }[]>`
            SELECT * FROM private.trip_participant_display_names(${tripIds}::uuid[])`,
      );
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(SupabaseJwtVerifier)
        .useValue(verifier())
        .compile();

      app = moduleRef.createNestApplication();
      await configureApplication(app as NestExpressApplication);
      rls = app.get(RlsUnitOfWork);
      await wipe();

      for (const who of ["a", "b", "c", "e"] as Who[]) {
        await as(who, request(httpServer(app)).put("/profile"))
          .send({
            avatarUrl: null,
            baseCurrency: "EUR",
            displayName: `Trips Integration ${who.toUpperCase()}`,
            homeIanaZone: "Europe/Paris",
            locale: "fr-FR",
          })
          .expect(200);
      }

      for (const who of ["a", "b", "c"] as const) {
        const response = await post(who, "/travelers", {
          ...names[who],
          birthDate: "1990-05-14",
          linkToAuthenticatedAccount: true,
          nationality: "FR",
          residenceCountry: "FR",
        }).expect(201);
        traveler[who] = createTravelerResponseSchema.parse(response.body).id;
      }
    }, 90_000);

    afterAll(async () => {
      await wipe();
      await closePrivilegedFixture();
      await app.close();
    }, 90_000);

    describe("atomic creation", () => {
      it("creates the trip AND the owner participant in one call, with the airport code", async () => {
        const response = await post(
          "a",
          "/trips",
          tripBody("Tokyo atomic", { source: "iata", iataCode: "NRT" }),
        ).expect(201);
        const trip = createTripResponseSchema.parse(response.body);
        tripId = trip.id;

        expect(trip.destinationIataCode).toBe("NRT");
        expect(trip.placeId).not.toBeNull();
        expect(trip.ianaZone).toBe("Asia/Tokyo");
        expect(trip.participants).toEqual([
          {
            id: expect.any(String) as string,
            travelerId: traveler.a,
            role: "owner",
            inviteStatus: "accepted",
            displayName: "Ada Owner",
          },
        ]);

        const rows = await rls.execute(authFor("a", traveler.a ?? null), (tx) =>
          tx.tripParticipant.findMany({ where: { tripId } }),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          role: "OWNER",
          inviteStatus: "ACCEPTED",
          travelerId: traveler.a,
        });
      }, 60_000);

      it("keeps the participants endpoint compatible: the same owner call returns the same participant", async () => {
        const before = createTripResponseSchema.parse(
          (await get("a", `/trips/${tripId}`).expect(200)).body,
        );

        const again = await post("a", `/trips/${tripId}/participants`, {
          travelerId: traveler.a,
          role: "owner",
          inviteStatus: "accepted",
        }).expect(201);

        expect((again.body as { id: string }).id).toBe(
          before.participants[0]?.id,
        );
        const after = createTripResponseSchema.parse(
          (await get("a", `/trips/${tripId}`).expect(200)).body,
        );
        expect(after.participants).toHaveLength(1);

        await post("a", `/trips/${tripId}/participants`, {
          travelerId: traveler.a,
          role: "viewer",
          inviteStatus: "accepted",
        }).expect(409);
      }, 60_000);

      it("refuses an account with no traveler with a stable code, and leaves no trip", async () => {
        const response = await post(
          "e",
          "/trips",
          tripBody("No traveler", { source: "iata", iataCode: "NRT" }),
        ).expect(409);

        expect(response.body).toEqual({
          error: expect.any(String) as string,
          code: "TRAVELER_REQUIRED",
        });
        expect(await countTrips("e")).toBe(0);
      }, 60_000);

      it("leaves no trip behind when the owner step fails (rolled back in the database)", async () => {
        const real = new PrismaParticipantRepository();
        const failing: IParticipantRepository = {
          create: () => Promise.reject(new Error("owner step failed")),
          delete: (tx, trip, participant) => real.delete(tx, trip, participant),
          findAll: (tx, trip) => real.findAll(tx, trip),
          findById: (tx, trip, participant) =>
            real.findById(tx, trip, participant),
          findByTraveler: () => Promise.resolve(null),
          update: (tx, trip, participant, input) =>
            real.update(tx, trip, participant, input),
        };
        const moduleRef = await Test.createTestingModule({
          imports: [AppModule],
        })
          .overrideProvider(SupabaseJwtVerifier)
          .useValue(verifier())
          .overrideProvider(PARTICIPANT_REPOSITORY)
          .useValue(failing)
          .compile();
        const broken = moduleRef.createNestApplication();
        await configureApplication(broken as NestExpressApplication);

        try {
          const before = await countTrips("a");

          await request(httpServer(broken))
            .post("/trips")
            .set("Authorization", `Bearer ${tokens.a}`)
            .send(
              tripBody("Rollback probe", { source: "iata", iataCode: "NRT" }),
            )
            .expect(500);

          expect(await countTrips("a", "Rollback probe")).toBe(0);
          expect(await countTrips("a")).toBe(before);
        } finally {
          await broken.close();
        }
      }, 90_000);
    });

    describe("coordinates", () => {
      const placesCount = () =>
        rls.execute(authFor("a", traveler.a ?? null), (tx) => tx.place.count());

      it.each([
        ["Paris", 48.8566, 2.3522, "Europe/Paris"],
        ["Tokyo", 35.6762, 139.6503, "Asia/Tokyo"],
      ])(
        "resolves %s coordinates at runtime to %s, creating no place",
        async (name, latitude, longitude, ianaZone) => {
          const placesBefore = await placesCount();

          const response = await post(
            "a",
            "/trips",
            tripBody(`${name} by coordinates`, {
              source: "coordinates",
              latitude,
              longitude,
            }),
          ).expect(201);
          const trip = createTripResponseSchema.parse(response.body);

          expect(trip.ianaZone).toBe(ianaZone);
          expect(trip.placeId).toBeNull();
          expect(trip.destinationIataCode).toBeNull();
          expect(trip.destinationCity.length).toBeGreaterThan(0);
          expect(trip.participants).toHaveLength(1);
          expect(await placesCount()).toBe(placesBefore);
        },
        60_000,
      );

      it("refuses an ocean point with a 422 and a stable code, and leaves no trip", async () => {
        const before = await countTrips("a");

        const response = await post(
          "a",
          "/trips",
          tripBody("Mid-Atlantic", {
            source: "coordinates",
            latitude: 0,
            longitude: -30,
          }),
        ).expect(422);

        expect(response.body).toEqual({
          error: "No authoritative IANA zone exists for these coordinates",
          code: "COORDINATES_NO_ZONE",
          field: "destination",
        });
        expect(await countTrips("a")).toBe(before);
      }, 60_000);

      it("refuses a point with no known place within 50 km, naming the reason", async () => {
        // Middle of the Sahara: a real zone, but no airport or station nearby.
        const response = await post(
          "a",
          "/trips",
          tripBody("Sahara", {
            source: "coordinates",
            latitude: 23.4,
            longitude: 11.9,
          }),
        ).expect(422);

        expect(response.body).toMatchObject({
          code: "DESTINATION_NO_NEARBY_PLACE",
        });
      }, 60_000);
    });

    describe("changing the destination", () => {
      it("moves to coordinates and back to an airport with the same rules", async () => {
        const toParis = createTripResponseSchema.parse(
          (
            await patch("a", `/trips/${tripId}`, {
              destination: {
                source: "coordinates",
                latitude: 48.8566,
                longitude: 2.3522,
              },
            }).expect(200)
          ).body,
        );
        expect(toParis).toMatchObject({
          ianaZone: "Europe/Paris",
          placeId: null,
          destinationIataCode: null,
        });
        expect(toParis.participants).toHaveLength(1);

        const toCdg = createTripResponseSchema.parse(
          (
            await patch("a", `/trips/${tripId}`, {
              destination: { source: "iata", iataCode: "CDG" },
            }).expect(200)
          ).body,
        );
        expect(toCdg).toMatchObject({
          ianaZone: "Europe/Paris",
          destinationIataCode: "CDG",
        });
        expect(toCdg.placeId).not.toBeNull();
      }, 60_000);

      it("refuses an unplaceable destination and leaves the trip as it was", async () => {
        const before: unknown = (await get("a", `/trips/${tripId}`).expect(200))
          .body;

        await patch("a", `/trips/${tripId}`, {
          destination: { source: "coordinates", latitude: 0, longitude: -30 },
        }).expect(422);

        expect((await get("a", `/trips/${tripId}`).expect(200)).body).toEqual(
          before,
        );
      }, 60_000);
    });

    describe("participants in the lists", () => {
      it("embeds the participants in GET /trips with one participants read for ALL trips", async () => {
        const tripReads = vi.spyOn(PrismaTripRepository.prototype, "findAll");
        const nameReads = vi.spyOn(
          PrismaTripRepository.prototype,
          "findParticipantDisplayNames",
        );
        const perTripReads = vi.spyOn(
          PrismaParticipantRepository.prototype,
          "findAll",
        );

        try {
          const list = (await get("a", "/trips").expect(200)).body as unknown[];
          const trips = list.map((item) =>
            createTripResponseSchema.parse(item),
          );

          expect(trips.length).toBeGreaterThanOrEqual(3);
          for (const trip of trips) {
            expect(trip.participants).toHaveLength(1);
            expect(trip.participants[0]?.displayName).toBe("Ada Owner");
          }
          // However many trips: one trip read, one name read, no per-trip read.
          expect(tripReads).toHaveBeenCalledTimes(1);
          expect(nameReads).toHaveBeenCalledTimes(1);
          expect(perTripReads).not.toHaveBeenCalled();
        } finally {
          vi.restoreAllMocks();
        }
      }, 60_000);
    });

    describe("the display-name boundary", () => {
      let ownerParticipantId: string;
      let guestParticipantId: string;
      let pendingParticipantId: string;

      beforeAll(async () => {
        const created = createTripResponseSchema.parse(
          (await get("a", `/trips/${tripId}`).expect(200)).body,
        );
        ownerParticipantId = created.participants[0]?.id as string;

        // The owner can only INVITE another account's traveler (pending);
        // accepting is B's own act, stood in for by the privileged fixture.
        const guest = await post("a", `/trips/${tripId}/participants`, {
          travelerId: traveler.b,
          role: "viewer",
          inviteStatus: "pending",
        }).expect(201);
        guestParticipantId = (guest.body as { id: string }).id;
        await acceptInvitationAsInvitee(guestParticipantId, utcNowStoredDate());

        const pending = await post("a", `/trips/${tripId}/participants`, {
          travelerId: traveler.c,
          role: "viewer",
          inviteStatus: "pending",
        }).expect(201);
        pendingParticipantId = (pending.body as { id: string }).id;
      }, 60_000);

      function namesIn(body: unknown): Record<string, string | null> {
        return Object.fromEntries(
          createTripResponseSchema
            .parse(body)
            .participants.map((p) => [p.id, p.displayName]),
        );
      }

      it("shows the owner every ACCEPTED participant's name, and no name for a stranger's pending invitee", async () => {
        const seen = namesIn(
          (await get("a", `/trips/${tripId}`).expect(200)).body,
        );

        expect(seen).toEqual({
          [ownerParticipantId]: "Ada Owner",
          [guestParticipantId]: "Bea Guest",
          [pendingParticipantId]: null,
        });
      }, 60_000);

      it("shows an accepted participant the same names, and nothing else of anyone", async () => {
        const response = await get("b", `/trips/${tripId}`).expect(200);
        const seen = namesIn(response.body);

        expect(seen).toEqual({
          [ownerParticipantId]: "Ada Owner",
          [guestParticipantId]: "Bea Guest",
          [pendingParticipantId]: null,
        });
        for (const participant of (response.body as { participants: object[] })
          .participants) {
          expect(Object.keys(participant).sort()).toEqual([
            "displayName",
            "id",
            "inviteStatus",
            "role",
            "travelerId",
          ]);
        }
      }, 60_000);

      it("still keeps the owner's traveler unreadable to the participant: only the NAME crosses", async () => {
        await get("b", `/travelers/${traveler.a}`).expect(404);
        const own = (await get("b", "/travelers").expect(200)).body as {
          id: string;
        }[];
        expect(own.map((item) => item.id)).toEqual([traveler.b]);

        const direct = await rls.execute(
          authFor("b", traveler.b ?? null),
          (tx) =>
            tx.travelerProfile.findMany({
              where: { id: traveler.a as string },
            }),
        );
        expect(direct).toEqual([]);
      }, 60_000);

      it("shows a pending invitee nothing: not the trip, not its names", async () => {
        await get("c", `/trips/${tripId}`).expect(404);
        expect(
          ((await get("c", "/trips").expect(200)).body as unknown[]).length,
        ).toBe(0);
        expect(await namesSeenBy("c", [tripId])).toEqual([]);
      }, 60_000);

      it("shows a non-participant nothing", async () => {
        await get("e", `/trips/${tripId}`).expect(404);
        expect(await namesSeenBy("e", [tripId])).toEqual([]);
      }, 60_000);

      it("gives the function itself to an accepted participant as two columns and the accepted names only", async () => {
        const rows = await namesSeenBy("b", [tripId]);

        expect(rows.map((row) => Object.keys(row).sort())).toEqual([
          NAME_FUNCTION_KEYS,
          NAME_FUNCTION_KEYS,
        ]);
        expect(
          Object.fromEntries(
            rows.map((row) => [row.participant_id, row.display_name]),
          ),
        ).toEqual({
          [ownerParticipantId]: "Ada Owner",
          [guestParticipantId]: "Bea Guest",
        });
      }, 60_000);

      it("returns nothing for trips that do not exist or are not the caller's", async () => {
        expect(
          await namesSeenBy("a", ["98100000-0000-4000-8000-0000000000ff"]),
        ).toEqual([]);
        expect(await namesSeenBy("a", [])).toEqual([]);
      }, 60_000);
    });

    it("leaves the fixture removable: no trip survives the wipe", async () => {
      await wipe();

      for (const who of Object.keys(ids) as Who[]) {
        expect(await countTrips(who)).toBe(0);
      }
    }, 60_000);
  },
);
