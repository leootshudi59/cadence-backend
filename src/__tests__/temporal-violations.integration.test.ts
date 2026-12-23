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

// B5b proof: the hostile CDG→HEL→NRT booking with its 35-minute Helsinki
// connection and no lodging, through the API. Fixed accounts, like
// crud.integration and violations.integration, but their own so the files can
// never interfere: account A owns the fixture and is wiped before and after;
// account B owns nothing and must see nothing of A.
const accountId = "98000000-0000-4000-8000-000000000001";
const otherAccountId = "98000000-0000-4000-8000-000000000002";
const unknownTripId = "98000000-0000-4000-8000-0000000000ff";
const accessToken = "temporal-integration-token-a";
const otherAccessToken = "temporal-integration-token-b";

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

const claims = claimsFor(accountId, "temporal-a@seed.cadence.local");
const otherClaims = claimsFor(otherAccountId, "temporal-b@seed.cadence.local");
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

/**
 * CDG → HEL → NRT as in the hostile fixture: the first leg lands in Helsinki
 * at 14:50 local, the second leaves at 15:25 — a 35-minute connection.
 */
function hostileFlight(travelerId: string) {
  return {
    type: "flight" as const,
    bookingReference: "TEMPORAL-CDG-HEL-NRT",
    segments: [
      {
        airlineName: "Finnair",
        carrierCode: "AY",
        flightNumber: "1572",
        departure: { iataCode: "CDG", local: "2027-04-01T10:50" },
        arrival: { iataCode: "HEL", local: "2027-04-01T14:50" },
        travelers: [{ travelerId, seat: "12A" }],
      },
      {
        airlineName: "Finnair",
        carrierCode: "AY",
        flightNumber: "73",
        departure: { iataCode: "HEL", local: "2027-04-01T15:25" },
        arrival: { iataCode: "NRT", local: "2027-04-02T12:55" },
        travelers: [{ travelerId, seat: "12A" }],
      },
    ],
  };
}

describe.skipIf(!hasRlsRuntimeEnvironment())(
  "Nest hosted family B violations through rls_client",
  () => {
    let app: INestApplication;
    let rlsUnitOfWork: RlsUnitOfWork;
    let travelerId: string;
    let tripId: string;
    let bookingId: string;
    let destinationCity: string;

    async function resetFixture(): Promise<void> {
      await rlsUnitOfWork.execute(auth, async (transaction) => {
        await transaction.trip.deleteMany({ where: { ownerId: accountId } });
        await transaction.travelerProfile.deleteMany({
          where: { ownerId: accountId },
        });
      });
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

    it("arranges the hostile trip: one two-leg flight, a 35-minute Helsinki connection, no lodging", async () => {
      const profile = await asAccountA(request(httpServer(app)).put("/profile"))
        .send({
          avatarUrl: null,
          baseCurrency: "EUR",
          displayName: "Temporal Integration",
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
          firstName: "Temporal",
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
          endDate: "2027-04-10",
          startDate: "2027-04-01",
          status: "planned",
          title: "Tokyo via a tight Helsinki connection",
        })
        .expect(201);
      const tripBody = createTripResponseSchema.parse(trip.body);
      expect(tripBody.ianaZone).toBe("Asia/Tokyo");
      destinationCity = tripBody.destinationCity;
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

      const booking = await asAccountA(
        request(httpServer(app)).post(`/trips/${tripId}/bookings`),
      )
        .send({
          details: hostileFlight(travelerId),
          title: "Paris to Tokyo via Helsinki",
        })
        .expect(201);
      const bookingBody = createBookingResponseSchema.parse(booking.body);
      expect(bookingBody.details?.type).toBe("flight");
      bookingId = bookingBody.id;
    }, 120_000);

    it("returns B.CONNECTION_TOO_SHORT as the highest severity, with the booking id, next to the night gap", async () => {
      const response = await asAccountA(
        request(httpServer(app)).get(`/trips/${tripId}/violations`),
      ).expect(200);

      const violations = listTripViolationsResponseSchema.parse(response.body);

      expect(violations).toEqual([
        // blocking comes first: 35 minutes is under the 45-minute threshold
        {
          ruleId: "B.CONNECTION_TOO_SHORT",
          severity: "blocking",
          message:
            'Connection of 35 minutes between legs 1 and 2 of "Paris to Tokyo via Helsinki": arrives 2027-04-01 14:50 (Europe/Helsinki), departs 2027-04-01 15:25 (Europe/Helsinki). Under 45 minutes is treated as infeasible and under 60 as risky.',
          affectedTravelers: [travelerId],
          relatedBookingIds: [bookingId],
          suggestion:
            "Allow at least 60 minutes between the two legs, or rebook so the connection is longer.",
          anchor: {
            kind: "instant",
            at: "2027-04-01T11:50:00.000Z",
            ianaZone: "Europe/Helsinki",
          },
        },
        // then the warnings by anchor time: the open nights, then the way back
        {
          ruleId: "A.NIGHT_WITHOUT_LODGING",
          severity: "warning",
          message:
            "No lodging covers the 8 nights from 2027-04-02 to 2027-04-09, and no overnight transport spans them.",
          affectedTravelers: [travelerId],
          relatedBookingIds: [],
          suggestion:
            "Book accommodation for the nights from 2027-04-02 to 2027-04-09, or add the overnight transport that covers them.",
          anchor: {
            kind: "date-range",
            from: "2027-04-02",
            to: "2027-04-09",
          },
        },
        {
          ruleId: "A.MISSING_RETURN",
          severity: "warning",
          message: `Transport is booked for this trip, but none of it leaves Asia/Tokyo: no return journey from ${destinationCity} was found.`,
          affectedTravelers: [travelerId],
          relatedBookingIds: [bookingId],
          suggestion: `Add the transport that brings the group back from ${destinationCity}.`,
          anchor: { kind: "date", date: "2027-04-10" },
        },
      ]);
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
      expect(JSON.stringify(hidden.body)).not.toContain(bookingId);
      expect(hidden.headers["content-type"]).toBe(
        unknown.headers["content-type"],
      );
    }, 60_000);
  },
);
