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
import { createBookingResponseSchema } from "../dtos/booking";
import { createParticipantResponseSchema } from "../dtos/participant";
import { putProfileResponseSchema } from "../dtos/profile";
import { createTravelerResponseSchema } from "../dtos/traveler";
import { createTripResponseSchema } from "../dtos/trip";
import { listTripViolationsResponseSchema } from "../dtos/violation";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";

// Fixed accounts, like crud.integration: account A owns the fixture and is
// wiped before and after; account B owns nothing and must see nothing of A.
const accountId = "97000000-0000-4000-8000-000000000001";
const otherAccountId = "97000000-0000-4000-8000-000000000002";
const unknownTripId = "97000000-0000-4000-8000-0000000000ff";
const accessToken = "violations-integration-token-a";
const otherAccessToken = "violations-integration-token-b";

function claimsFor(sub: string, email: string): VerifiedSupabaseClaims {
  return {
    aud: "authenticated",
    email,
    exp: 4_102_444_800,
    iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
    role: "authenticated",
    sub,
  };
}

const claims = claimsFor(accountId, "violations-a@seed.cadence.local");
const otherClaims = claimsFor(
  otherAccountId,
  "violations-b@seed.cadence.local",
);
const auth: RequestAuth = {
  accountId,
  claims,
  travelerProfileId: null,
  userId: accountId,
};

function asAccountA(testRequest: request.Test): request.Test {
  return testRequest.set("Authorization", `Bearer ${accessToken}`);
}

function asAccountB(testRequest: request.Test): request.Test {
  return testRequest.set("Authorization", `Bearer ${otherAccessToken}`);
}

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

function flightDetails(
  travelerId: string,
  reference: string,
  segment: {
    carrierCode: string;
    flightNumber: string;
    from: string;
    fromLocal: string;
    to: string;
    toLocal: string;
  },
) {
  return {
    type: "flight" as const,
    bookingReference: reference,
    segments: [
      {
        airlineName: "Finnair",
        carrierCode: segment.carrierCode,
        flightNumber: segment.flightNumber,
        departure: { iataCode: segment.from, local: segment.fromLocal },
        arrival: { iataCode: segment.to, local: segment.toLocal },
        travelers: [{ travelerId, seat: "12A" }],
      },
    ],
  };
}

function lodgingBody(
  travelerId: string,
  title: string,
  checkIn: string,
  checkOut: string,
) {
  const location = { source: "iata" as const, iataCode: "NRT" };

  return {
    details: { type: "lodging" as const },
    schedule: {
      start: { local: checkIn, location },
      end: { local: checkOut, location },
    },
    title,
    travelers: [{ travelerId }],
  };
}

describe.skipIf(!hasRlsRuntimeEnvironment())(
  "Nest hosted trip violations through rls_client",
  () => {
    let app: INestApplication;
    let rlsUnitOfWork: RlsUnitOfWork;
    let travelerId: string;
    let tripId: string;
    let lodgingIds: string[] = [];

    async function resetFixture(): Promise<void> {
      await rlsUnitOfWork.execute(auth, async (transaction) => {
        await transaction.trip.deleteMany({ where: { ownerId: accountId } });
        await transaction.travelerProfile.deleteMany({
          where: { ownerId: accountId },
        });
      });
    }

    async function createBooking(body: object): Promise<string> {
      const response = await asAccountA(
        request(httpServer(app)).post(`/trips/${tripId}/bookings`),
      )
        .send(body)
        .expect(201);

      return createBookingResponseSchema.parse(response.body).id;
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(SupabaseJwtVerifier)
        .useValue({
          verify: vi.fn((token: string) => {
            if (token === accessToken) return Promise.resolve(claims);
            if (token === otherAccessToken) return Promise.resolve(otherClaims);
            return Promise.reject(new Error("Invalid token"));
          }),
        })
        .compile();

      app = moduleRef.createNestApplication();
      await configureApplication(app as NestExpressApplication);
      rlsUnitOfWork = app.get(RlsUnitOfWork);
      await resetFixture();
    }, 60_000);

    afterAll(async () => {
      await resetFixture();
      await app.close();
    }, 60_000);

    it("arranges a Tokyo trip with a flight in, a flight out and one uncovered night", async () => {
      const profile = await asAccountA(request(httpServer(app)).put("/profile"))
        .send({
          avatarUrl: null,
          baseCurrency: "EUR",
          displayName: "Violations Integration",
          homeIanaZone: "Europe/Paris",
          locale: "fr-FR",
        })
        .expect(200);
      putProfileResponseSchema.parse(profile.body);

      const traveler = await asAccountA(
        request(httpServer(app)).post("/travelers"),
      )
        .send({
          birthDate: "1990-05-14",
          firstName: "Violations",
          lastName: "Traveler",
          linkToAuthenticatedAccount: true,
          nationality: "FR",
          residenceCountry: "FR",
        })
        .expect(201);
      travelerId = createTravelerResponseSchema.parse(traveler.body).id;

      const trip = await asAccountA(request(httpServer(app)).post("/trips"))
        .send({
          destination: { iataCode: "NRT", source: "iata" },
          endDate: "2027-06-06",
          startDate: "2027-06-01",
          status: "planned",
          title: "Tokyo with a gap night",
        })
        .expect(201);
      const tripBody = createTripResponseSchema.parse(trip.body);
      expect(tripBody.ianaZone).toBe("Asia/Tokyo");
      tripId = tripBody.id;

      const participant = await asAccountA(
        request(httpServer(app)).post(`/trips/${tripId}/participants`),
      )
        .send({
          canViewDocuments: false,
          inviteStatus: "accepted",
          role: "owner",
          travelerId,
        })
        .expect(201);
      createParticipantResponseSchema.parse(participant.body);

      // Overnight flight: leaves Paris on the 1st, lands in Tokyo on the 2nd.
      await createBooking({
        details: flightDetails(travelerId, "VIOL-OUT", {
          carrierCode: "AY",
          flightNumber: "1573",
          from: "CDG",
          fromLocal: "2027-06-01T22:30",
          to: "NRT",
          toLocal: "2027-06-02T17:30",
        }),
        title: "Paris to Tokyo",
      });
      await createBooking({
        details: flightDetails(travelerId, "VIOL-BACK", {
          carrierCode: "AY",
          flightNumber: "74",
          from: "NRT",
          fromLocal: "2027-06-06T12:00",
          to: "CDG",
          toLocal: "2027-06-06T18:00",
        }),
        title: "Tokyo to Paris",
      });

      // Nights of the 2nd and 3rd, then the 5th: the night of the 4th is open.
      lodgingIds = [
        await createBooking(
          lodgingBody(
            travelerId,
            "Hotel A",
            "2027-06-02T15:00",
            "2027-06-04T11:00",
          ),
        ),
        await createBooking(
          lodgingBody(
            travelerId,
            "Hotel B",
            "2027-06-05T15:00",
            "2027-06-06T10:00",
          ),
        ),
      ];
    }, 120_000);

    it("returns A.NIGHT_WITHOUT_LODGING for the gap night, computed on read", async () => {
      const response = await asAccountA(
        request(httpServer(app)).get(`/trips/${tripId}/violations`),
      ).expect(200);

      const violations = listTripViolationsResponseSchema.parse(response.body);

      expect(violations).toEqual([
        {
          ruleId: "A.NIGHT_WITHOUT_LODGING",
          severity: "warning",
          message:
            "No lodging covers the night of 2027-06-04, and no overnight transport spans it.",
          affectedTravelers: [travelerId],
          relatedBookingIds: [...lodgingIds].sort(),
          suggestion:
            "Book accommodation for the night of 2027-06-04, or add the overnight transport that covers it.",
          anchor: {
            kind: "date-range",
            from: "2027-06-04",
            to: "2027-06-04",
          },
        },
      ]);
    }, 60_000);

    it("recomputes from the current bookings: covering the night clears the violation", async () => {
      await createBooking(
        lodgingBody(
          travelerId,
          "Hotel C",
          "2027-06-04T15:00",
          "2027-06-05T11:00",
        ),
      );

      const response = await asAccountA(
        request(httpServer(app)).get(`/trips/${tripId}/violations`),
      ).expect(200);

      expect(listTripViolationsResponseSchema.parse(response.body)).toEqual([]);
    }, 60_000);

    it("answers a caller who cannot see the trip exactly like an unknown trip, with no existence leak", async () => {
      const hidden = await asAccountB(
        request(httpServer(app)).get(`/trips/${tripId}/violations`),
      ).expect(404);
      const unknown = await asAccountB(
        request(httpServer(app)).get(`/trips/${unknownTripId}/violations`),
      ).expect(404);
      const sameTripOtherRoute = await asAccountB(
        request(httpServer(app)).get(`/trips/${tripId}`),
      ).expect(404);

      expect(hidden.body).toEqual({
        error: "Trip not found",
        code: "TRIP_NOT_FOUND",
      });
      expect(hidden.body).toEqual(unknown.body);
      expect(hidden.body).toEqual(sameTripOtherRoute.body);
      expect(hidden.headers["content-type"]).toBe(
        unknown.headers["content-type"],
      );
    }, 60_000);

    it("keeps the same guard and parameter validation as the other trip routes", async () => {
      await request(httpServer(app))
        .get(`/trips/${tripId}/violations`)
        .expect(401, { error: "Unauthorized" });

      const malformed = await asAccountA(
        request(httpServer(app)).get("/trips/not-a-uuid/violations"),
      );
      const malformedOtherRoute = await asAccountA(
        request(httpServer(app)).get("/trips/not-a-uuid"),
      );

      expect(malformed.status).toBe(malformedOtherRoute.status);
      expect(malformed.status).toBe(400);
    }, 60_000);
  },
);
