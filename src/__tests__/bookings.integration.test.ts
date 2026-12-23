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
import { BOOKING_TRAVELER_REPOSITORY } from "../constants/repository-tokens.constants";
import { utcNowStoredDate } from "../domain/time";
import {
  createBookingResponseSchema,
  type BookingResponse,
} from "../dtos/booking";
import { createTravelerResponseSchema } from "../dtos/traveler";
import { createTripResponseSchema } from "../dtos/trip";
import type { IBookingTravelerRepository } from "../repositories/interfaces/IBookingTravelerRepository";
import { PrismaBookingTravelerRepository } from "../repositories/prisma/prisma-booking-traveler.repository";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import {
  acceptInvitationAsInvitee,
  closePrivilegedFixture,
} from "./testing/privileged-fixture";

/*
 * Hosted proof of the booking API gaps (step 52), through rls_client, on two
 * fixed accounts wiped before and after: A owns the trip and has the traveler
 * "Ada Owner"; B is an ACCEPTED viewer with the traveler "Bea Guest" (accepted
 * through the privileged stand-in for the invitee's future command).
 */

const ids = {
  a: "98200000-0000-4000-8000-000000000001",
  b: "98200000-0000-4000-8000-000000000002",
} as const;
type Who = keyof typeof ids;
const tokens: Record<Who, string> = {
  a: "bookings-integration-token-a",
  b: "bookings-integration-token-b",
};

function claimsFor(who: Who): VerifiedSupabaseClaims {
  return {
    aud: "authenticated",
    email: `bookings-${who}@seed.cadence.local`,
    exp: 4_102_444_800,
    iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
    role: "authenticated",
    sub: ids[who],
  };
}

function authFor(who: Who): RequestAuth {
  return {
    accountId: ids[who],
    claims: claimsFor(who),
    travelerProfileId: null,
    userId: ids[who],
  };
}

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

const httpServer = (app: INestApplication): Server =>
  app.getHttpServer() as Server;

const NRT = { source: "iata", iataCode: "NRT" } as const;

describe.skipIf(!hasRlsRuntimeEnvironment())(
  "Nest hosted booking API gaps through rls_client",
  () => {
    let app: INestApplication;
    let rls: RlsUnitOfWork;
    let tripId: string;
    const traveler: Partial<Record<Who, string>> = {};

    const as = (who: Who, test: request.Test) =>
      test.set("Authorization", `Bearer ${tokens[who]}`);
    const get = (who: Who, path: string) =>
      as(who, request(httpServer(app)).get(path));
    const post = (who: Who, path: string, body: object) =>
      as(who, request(httpServer(app)).post(path)).send(body);
    const patch = (who: Who, path: string, body: object) =>
      as(who, request(httpServer(app)).patch(path)).send(body);

    const lodging = (title: string, extra: object = {}) => ({
      title,
      details: { type: "lodging" },
      schedule: {
        start: { local: "2027-06-01T15:00", location: NRT },
        end: { local: "2027-06-04T11:00", location: NRT },
      },
      travelers: [{ travelerId: traveler.a }, { travelerId: traveler.b }],
      ...extra,
    });

    async function createLodging(title: string, extra: object = {}) {
      const response = await post(
        "a",
        `/trips/${tripId}/bookings`,
        lodging(title, extra),
      ).expect(201);

      return createBookingResponseSchema.parse(response.body);
    }

    async function assigned(bookingId: string): Promise<string[]> {
      const response = await get(
        "a",
        `/bookings/${bookingId}/travelers`,
      ).expect(200);

      return (response.body as { travelerId: string }[])
        .map((item) => item.travelerId)
        .sort();
    }

    const bookingCount = (title?: string) =>
      rls.execute(authFor("a"), (tx) =>
        tx.booking.count({ where: { tripId, ...(title ? { title } : {}) } }),
      );

    async function wipe(): Promise<void> {
      for (const who of Object.keys(ids) as Who[]) {
        await rls.execute(authFor(who), async (tx) => {
          await tx.trip.deleteMany({ where: { ownerId: ids[who] } });
          await tx.travelerProfile.deleteMany({ where: { ownerId: ids[who] } });
        });
      }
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

      for (const who of ["a", "b"] as Who[]) {
        await as(who, request(httpServer(app)).put("/profile"))
          .send({
            avatarUrl: null,
            baseCurrency: "EUR",
            displayName: `Bookings Integration ${who.toUpperCase()}`,
            homeIanaZone: "Europe/Paris",
            locale: "fr-FR",
          })
          .expect(200);
        const response = await post(who, "/travelers", {
          firstName: who === "a" ? "Ada" : "Bea",
          lastName: who === "a" ? "Owner" : "Guest",
          birthDate: "1990-05-14",
          linkToAuthenticatedAccount: true,
          nationality: "FR",
          residenceCountry: "FR",
        }).expect(201);
        traveler[who] = createTravelerResponseSchema.parse(response.body).id;
      }

      const trip = await post("a", "/trips", {
        title: "Bookings fixture",
        destination: NRT,
        startDate: "2027-06-01",
        endDate: "2027-06-08",
        status: "planned",
      }).expect(201);
      tripId = createTripResponseSchema.parse(trip.body).id;

      const invitation = await post("a", `/trips/${tripId}/participants`, {
        travelerId: traveler.b,
        role: "viewer",
        inviteStatus: "pending",
      }).expect(201);
      await acceptInvitationAsInvitee(
        (invitation.body as { id: string }).id,
        utcNowStoredDate(),
      );
    }, 90_000);

    afterAll(async () => {
      await wipe();
      await closePrivilegedFixture();
      await app.close();
    }, 90_000);

    describe("atomic creation", () => {
      it("creates a lodging with its travelers in ONE call, and the web's old second call changes nothing", async () => {
        const booking = await createLodging("Lodging with travelers");

        expect(await assigned(booking.id)).toEqual(
          [traveler.a, traveler.b].sort(),
        );

        // What the current web still does afterwards: it must not fail.
        const again = await post("a", `/bookings/${booking.id}/travelers`, {
          travelerId: traveler.a,
        }).expect(201);
        expect((again.body as { travelerId: string }).travelerId).toBe(
          traveler.a,
        );
        expect(await assigned(booking.id)).toHaveLength(2);

        await post("a", `/bookings/${booking.id}/travelers`, {
          travelerId: traveler.a,
          seat: "9Z",
        }).expect(409);
      }, 60_000);

      it("refuses a booking with no travelers, with a code and a field, and leaves nothing", async () => {
        const before = await bookingCount();

        for (const travelers of [undefined, []]) {
          const response = await post(
            "a",
            `/trips/${tripId}/bookings`,
            lodging("Nobody", { travelers }),
          ).expect(400);

          expect(response.body).toEqual({
            error: "A booking needs at least one traveler",
            code: "TRAVELERS_REQUIRED",
            field: "travelers",
          });
        }
        expect(await bookingCount()).toBe(before);
      }, 60_000);

      it("leaves no booking behind when an assignment fails (rolled back in the database)", async () => {
        const real = new PrismaBookingTravelerRepository();
        const failing: IBookingTravelerRepository = {
          create: (tx, input) => real.create(tx, input),
          delete: (tx, booking, id) => real.delete(tx, booking, id),
          findAll: (tx, booking) => real.findAll(tx, booking),
          findAllForTrip: (tx, trip) => real.findAllForTrip(tx, trip),
          findById: (tx, booking, id) => real.findById(tx, booking, id),
          findByTraveler: (tx, booking, who) =>
            real.findByTraveler(tx, booking, who),
          syncForBooking: () => Promise.reject(new Error("assignment failed")),
          update: (tx, booking, id, input) =>
            real.update(tx, booking, id, input),
        };
        const moduleRef = await Test.createTestingModule({
          imports: [AppModule],
        })
          .overrideProvider(SupabaseJwtVerifier)
          .useValue(verifier())
          .overrideProvider(BOOKING_TRAVELER_REPOSITORY)
          .useValue(failing)
          .compile();
        const broken = moduleRef.createNestApplication();
        await configureApplication(broken as NestExpressApplication);

        try {
          const before = await bookingCount();

          await request(httpServer(broken))
            .post(`/trips/${tripId}/bookings`)
            .set("Authorization", `Bearer ${tokens.a}`)
            .send(lodging("Rollback probe"))
            .expect(500);

          expect(await bookingCount("Rollback probe")).toBe(0);
          expect(await bookingCount()).toBe(before);
        } finally {
          await broken.close();
        }
      }, 90_000);

      it("answers a trip that does not exist with a 404 and its code, not a 500", async () => {
        const response = await post(
          "a",
          "/trips/98200000-0000-4000-8000-0000000000ff/bookings",
          lodging("Nowhere"),
        ).expect(404);

        expect(response.body).toEqual({
          error: "Trip not found",
          code: "TRIP_NOT_FOUND",
        });
      }, 60_000);

      it("refuses a traveler who is not on the trip, naming it, and a viewer who may not edit with a 403", async () => {
        const stranger = "98200000-0000-4000-8000-0000000000aa";
        const refused = await post(
          "a",
          `/trips/${tripId}/bookings`,
          lodging("Stranger", {
            travelers: [{ travelerId: traveler.a }, { travelerId: stranger }],
          }),
        ).expect(422);

        expect(refused.body).toMatchObject({
          code: "TRAVELER_NOT_ON_TRIP",
          field: "travelers[1].travelerId",
        });

        const forbidden = await post(
          "b",
          `/trips/${tripId}/bookings`,
          lodging("Viewer cannot"),
        ).expect(403);
        expect(forbidden.body).toMatchObject({ code: "FORBIDDEN" });
        expect(await bookingCount("Viewer cannot")).toBe(0);
      }, 60_000);
    });

    describe("edits keep assignments", () => {
      it("keeps the travelers through a title, a status, a details and a schedule change", async () => {
        const booking = await createLodging("Keeps its travelers");
        const both = [traveler.a, traveler.b].sort();

        await patch("a", `/trips/${tripId}/bookings/${booking.id}`, {
          title: "Renamed",
        }).expect(200);
        await patch("a", `/trips/${tripId}/bookings/${booking.id}`, {
          status: "pending",
        }).expect(200);
        await patch("a", `/trips/${tripId}/bookings/${booking.id}`, {
          details: { type: "lodging" },
        }).expect(200);
        await patch("a", `/trips/${tripId}/bookings/${booking.id}`, {
          schedule: {
            start: { local: "2027-06-02T15:00", location: NRT },
            end: { local: "2027-06-05T11:00", location: NRT },
          },
        }).expect(200);

        expect(await assigned(booking.id)).toEqual(both);
      }, 60_000);

      it("changes them only when the request sends them, and never leaves nobody", async () => {
        const booking = await createLodging("Changes its travelers");

        const changed = await patch(
          "a",
          `/trips/${tripId}/bookings/${booking.id}`,
          { travelers: [{ travelerId: traveler.b, seat: "B2" }] },
        ).expect(200);
        createBookingResponseSchema.parse(changed.body);
        expect(await assigned(booking.id)).toEqual([traveler.b]);

        const emptied = await patch(
          "a",
          `/trips/${tripId}/bookings/${booking.id}`,
          { travelers: [] },
        ).expect(400);
        expect(emptied.body).toMatchObject({
          code: "TRAVELERS_REQUIRED",
          field: "travelers",
        });
        expect(await assigned(booking.id)).toEqual([traveler.b]);
      }, 60_000);
    });

    describe("where a booking is", () => {
      const at = (latitude: number, longitude: number) => ({
        source: "coordinates",
        latitude,
        longitude,
      });

      it("takes arbitrary coordinates, resolves their zone and gives them back", async () => {
        const booking = await createLodging("Paris by coordinates", {
          schedule: {
            start: { local: "2027-06-01T15:00", location: at(48.8566, 2.3522) },
            end: { local: "2027-06-04T11:00", location: NRT },
          },
        });

        expect(booking).toMatchObject({
          startIanaZone: "Europe/Paris",
          startPlaceId: null,
          startCoordinates: { latitude: 48.8566, longitude: 2.3522 },
          endIanaZone: "Asia/Tokyo",
        });
        // The end is an airport: its own place's coordinates, never invented.
        expect(booking.endPlaceId).not.toBeNull();
        expect(booking.endCoordinates?.latitude).toBeCloseTo(35.77, 1);
        expect(booking.details).toEqual({ type: "lodging" });

        const read = createBookingResponseSchema.parse(
          (
            await get("a", `/trips/${tripId}/bookings/${booking.id}`).expect(
              200,
            )
          ).body,
        );
        expect(read.startCoordinates).toEqual(booking.startCoordinates);
      }, 60_000);

      it("moves the kept coordinates with the schedule, and drops them for a place", async () => {
        const booking = await createLodging("Moves", {
          schedule: {
            start: { local: "2027-06-01T15:00", location: at(48.8566, 2.3522) },
          },
        });

        const moved = createBookingResponseSchema.parse(
          (
            await patch("a", `/trips/${tripId}/bookings/${booking.id}`, {
              schedule: {
                start: {
                  local: "2027-06-01T15:00",
                  location: at(35.6762, 139.6503),
                },
              },
            }).expect(200)
          ).body,
        );
        expect(moved.startCoordinates).toEqual({
          latitude: 35.6762,
          longitude: 139.6503,
        });
        expect(moved.startIanaZone).toBe("Asia/Tokyo");

        const placed = createBookingResponseSchema.parse(
          (
            await patch("a", `/trips/${tripId}/bookings/${booking.id}`, {
              schedule: { start: { local: "2027-06-01T15:00", location: NRT } },
            }).expect(200)
          ).body,
        );
        expect(placed.startPlaceId).not.toBeNull();
        expect(placed.startCoordinates).not.toEqual(moved.startCoordinates);
      }, 60_000);

      it("gives a flight the coordinates of its first departure and last arrival", async () => {
        const response = await post("a", `/trips/${tripId}/bookings`, {
          title: "Paris to Tokyo",
          details: {
            type: "flight",
            segments: [
              {
                airlineName: "Air France",
                carrierCode: "AF",
                flightNumber: "276",
                departure: { iataCode: "CDG", local: "2027-06-01T13:00" },
                arrival: { iataCode: "NRT", local: "2027-06-02T09:00" },
                travelers: [{ travelerId: traveler.a }],
              },
            ],
          },
        }).expect(201);
        const flight: BookingResponse = createBookingResponseSchema.parse(
          response.body,
        );

        expect(flight.startCoordinates?.latitude).toBeCloseTo(49.0, 0);
        expect(flight.endCoordinates?.latitude).toBeCloseTo(35.77, 1);
      }, 60_000);

      it("answers an ocean point with a 422, its code and the field at fault, creating nothing", async () => {
        const before = await bookingCount();

        const response = await post(
          "a",
          `/trips/${tripId}/bookings`,
          lodging("Mid-Atlantic", {
            schedule: {
              start: { local: "2027-06-01T15:00", location: at(0, -30) },
            },
          }),
        ).expect(422);

        expect(response.body).toEqual({
          error: "No authoritative IANA zone exists for these coordinates",
          code: "COORDINATES_NO_ZONE",
          field: "schedule.start.location",
        });
        expect(await bookingCount()).toBe(before);
      }, 60_000);
    });

    describe("structured errors on the real API", () => {
      it("names the airport code at fault on a real 422", async () => {
        const response = await post(
          "a",
          `/trips/${tripId}/bookings`,
          lodging("Unknown airport", {
            schedule: {
              start: {
                local: "2027-06-01T15:00",
                location: { source: "iata", iataCode: "ZZZ" },
              },
            },
          }),
        ).expect(422);

        expect(response.body).toEqual({
          error: "No authoritative IANA zone exists for IATA code ZZZ",
          code: "IATA_CODE_UNKNOWN",
          field: "schedule.start.location.iataCode",
        });
      }, 60_000);

      it("names the input at fault on a real 400 and on a flight schedule error", async () => {
        const invalid = await post(
          "a",
          `/trips/${tripId}/bookings`,
          lodging("Bad time", {
            schedule: { start: { local: "tomorrow", location: NRT } },
          }),
        ).expect(400);
        expect(invalid.body).toEqual({
          error: "Validation failed",
          code: "VALIDATION_FAILED",
          field: "schedule.start.local",
        });

        const late = await post("a", `/trips/${tripId}/bookings`, {
          title: "Arrives before it leaves",
          details: {
            type: "flight",
            segments: [
              {
                airlineName: "Air France",
                carrierCode: "AF",
                flightNumber: "276",
                departure: { iataCode: "CDG", local: "2027-06-02T13:00" },
                arrival: { iataCode: "NRT", local: "2027-06-01T09:00" },
                travelers: [{ travelerId: traveler.a }],
              },
            ],
          },
        }).expect(422);
        expect(late.body).toMatchObject({
          code: "FLIGHT_ARRIVAL_BEFORE_DEPARTURE",
          field: "details.segments[0].arrival.local",
        });
      }, 60_000);

      it("answers a reversed trip date range with its code", async () => {
        const response = await patch("a", `/trips/${tripId}`, {
          startDate: "2027-07-01",
        }).expect(422);

        expect(response.body).toMatchObject({
          code: "DATE_RANGE_INVALID",
          field: "endDate",
        });
      }, 60_000);
    });

    it("leaves the fixture removable", async () => {
      await wipe();

      for (const who of Object.keys(ids) as Who[]) {
        expect(
          await rls.execute(authFor(who), (tx) =>
            tx.trip.count({ where: { ownerId: ids[who] } }),
          ),
        ).toBe(0);
      }
    }, 60_000);
  },
);
