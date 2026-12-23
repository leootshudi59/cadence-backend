import type { INestApplication } from "@nestjs/common";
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
  IDENTITY_REPOSITORY,
  LOCATION_REPOSITORY,
  PARTICIPANT_REPOSITORY,
  TRIP_REPOSITORY,
} from "../constants/repository-tokens.constants";
import type { Place, TripParticipant } from "../generated/prisma/client";
import type { ILocationRepository } from "../repositories/interfaces/ILocationRepository";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import type {
  ITripRepository,
  TripPersistenceInput,
  TripRecord,
} from "../repositories/interfaces/ITripRepository";
import { dateOnlyToStoredDate } from "../domain/time";
import { PrismaService } from "../repositories/prisma.service";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import { createTripResponseSchema } from "../dtos/trip";

/*
 * The trip routes through the real guard, validation pipe, serializer and
 * exception filter, with only the repositories faked: the HTTP contract of
 * atomic creation, the destination and the stable error codes.
 */

const ACCOUNT_ID = "10000000-0000-4000-8000-000000000001";
const TRAVELER_ID = "20000000-0000-4000-8000-000000000001";
const PLACE_ID = "40000000-0000-4000-8000-000000000001";
const claims: VerifiedSupabaseClaims = {
  aud: "authenticated",
  exp: 4_102_444_800,
  iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
  role: "authenticated",
  sub: ACCOUNT_ID,
};

const narita = {
  id: PLACE_ID,
  name: "Narita International Airport",
  city: "Narita",
  country: "JP",
  ianaZone: "Asia/Tokyo",
  iataCode: "NRT",
  category: "AIRPORT",
} as Place;

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

describe("trips over HTTP", () => {
  let app: NestExpressApplication;
  let linkedTraveler: string | null = TRAVELER_ID;
  let participants: TripParticipant[] = [];
  let trips: TripRecord[] = [];
  const created: TripPersistenceInput[] = [];

  const locationRepository = {
    findByCoordinates: vi.fn<ILocationRepository["findByCoordinates"]>(),
    findByIataCode: vi.fn<ILocationRepository["findByIataCode"]>(),
    findNearestPlace: vi.fn<ILocationRepository["findNearestPlace"]>(),
  };
  const NOW = dateOnlyToStoredDate("2026-12-15");

  // Standalone typed mocks (so the assertions below never unbind a method).
  const tripCreate = vi.fn<ITripRepository["create"]>((_tx, input) => {
    created.push(input);
    const record = {
      id: "30000000-0000-4000-8000-000000000001",
      ...input,
      status: input.status.toUpperCase(),
      createdAt: NOW,
      updatedAt: NOW,
      participants: [],
      place:
        input.placeId === null
          ? null
          : { category: "AIRPORT", iataCode: "NRT" },
    } as unknown as TripRecord;
    trips = [record];
    return Promise.resolve(record);
  });
  const tripFindAll = vi.fn<ITripRepository["findAll"]>(() =>
    Promise.resolve(trips.map((trip) => ({ ...trip, participants }))),
  );
  const tripFindById = vi.fn<ITripRepository["findById"]>((_tx, id) =>
    Promise.resolve(
      trips
        .filter((trip) => trip.id === id)
        .map((trip) => ({ ...trip, participants }))[0] ?? null,
    ),
  );
  const tripRepository: ITripRepository = {
    create: tripCreate,
    delete: vi.fn<ITripRepository["delete"]>(),
    findAll: tripFindAll,
    findById: tripFindById,
    findParticipantDisplayNames: vi
      .fn<ITripRepository["findParticipantDisplayNames"]>()
      .mockResolvedValue(new Map()),
    findRowById: vi.fn<ITripRepository["findRowById"]>(),
    update: vi.fn<ITripRepository["update"]>(),
  };

  const participantCreate = vi.fn<IParticipantRepository["create"]>(
    (_tx, input) => {
      const participant = {
        id: "50000000-0000-4000-8000-000000000001",
        tripId: input.tripId,
        travelerId: input.travelerId,
        role: input.role.toUpperCase(),
        inviteStatus: input.inviteStatus.toUpperCase(),
        canViewDocuments: input.canViewDocuments,
        invitedAt: NOW,
        respondedAt: NOW,
      } as unknown as TripParticipant;
      participants = [participant];
      return Promise.resolve(participant);
    },
  );
  const participantFindAll = vi.fn<IParticipantRepository["findAll"]>();
  const participantRepository: IParticipantRepository = {
    create: participantCreate,
    delete: vi.fn<IParticipantRepository["delete"]>(),
    findAll: participantFindAll,
    findById: vi.fn<IParticipantRepository["findById"]>(),
    findByTraveler: vi.fn<IParticipantRepository["findByTraveler"]>(
      (_tx, tripId, travelerId) =>
        Promise.resolve(
          participants.find(
            (p) => p.tripId === tripId && p.travelerId === travelerId,
          ) ?? null,
        ),
    ),
    update: vi.fn<IParticipantRepository["update"]>(),
  };

  const post = (body: unknown) =>
    request(httpServer(app))
      .post("/trips")
      .set("Authorization", "Bearer valid")
      .send(body as object);

  const body = (destination: unknown) => ({
    title: "Trip",
    destination,
    startDate: "2027-06-01",
    endDate: "2027-06-08",
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(RlsUnitOfWork)
      .useValue({
        execute: (
          _auth: unknown,
          operation: (tx: object) => Promise<unknown>,
        ) => operation({}),
        executeWithVerifiedClaims: (
          _c: unknown,
          operation: (tx: object) => Promise<unknown>,
        ) => operation({}),
      })
      .overrideProvider(IDENTITY_REPOSITORY)
      .useValue({
        findCurrentTravelerProfileId: () => Promise.resolve(linkedTraveler),
      })
      .overrideProvider(SupabaseJwtVerifier)
      .useValue({
        verify: (token: string) =>
          token === "valid"
            ? Promise.resolve(claims)
            : Promise.reject(new Error("bad")),
      })
      .overrideProvider(TRIP_REPOSITORY)
      .useValue(tripRepository)
      .overrideProvider(PARTICIPANT_REPOSITORY)
      .useValue(participantRepository)
      .overrideProvider(LOCATION_REPOSITORY)
      .useValue(locationRepository)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await configureApplication(app);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    linkedTraveler = TRAVELER_ID;
    participants = [];
    trips = [];
    created.length = 0;
    vi.clearAllMocks();
    locationRepository.findByCoordinates.mockResolvedValue(null);
    locationRepository.findNearestPlace.mockResolvedValue(null);
    locationRepository.findByIataCode.mockImplementation((_tx, code) =>
      Promise.resolve(code === "NRT" ? narita : null),
    );
  });

  describe("POST /trips", () => {
    it("creates the trip with its owner participant and shows the airport code", async () => {
      const response = await post(
        body({ source: "iata", iataCode: "NRT" }),
      ).expect(201);

      const trip = createTripResponseSchema.parse(response.body);
      expect(trip.destinationIataCode).toBe("NRT");
      expect(trip.placeId).toBe(PLACE_ID);
      expect(trip.participants).toEqual([
        {
          id: "50000000-0000-4000-8000-000000000001",
          travelerId: TRAVELER_ID,
          role: "owner",
          inviteStatus: "accepted",
          displayName: null,
        },
      ]);
    });

    it("answers a 409 with a stable code, and writes nothing, when the account has no traveler", async () => {
      linkedTraveler = null;

      const response = await post(
        body({ source: "iata", iataCode: "NRT" }),
      ).expect(409);

      expect(response.body).toEqual({
        error: expect.stringContaining("traveler") as string,
        code: "TRAVELER_REQUIRED",
      });
      expect(tripCreate).not.toHaveBeenCalled();
      expect(participantCreate).not.toHaveBeenCalled();
    });

    it.each([
      ["Paris", 48.8566, 2.3522, "Europe/Paris"],
      ["Tokyo", 35.6762, 139.6503, "Asia/Tokyo"],
    ])(
      "resolves %s coordinates at runtime, with no place id and none created",
      async (_n, latitude, longitude, zone) => {
        locationRepository.findNearestPlace.mockResolvedValue({
          ...narita,
          city: "Nearby",
          country: "XX",
        });

        const response = await post(
          body({ source: "coordinates", latitude, longitude }),
        ).expect(201);

        expect(response.body).toMatchObject({
          ianaZone: zone,
          placeId: null,
          destinationIataCode: null,
          destinationCity: "Nearby",
        });
      },
    );

    it("answers an ocean point with a 422 and a stable code", async () => {
      const response = await post(
        body({ source: "coordinates", latitude: 0, longitude: -30 }),
      ).expect(422);

      expect(response.body).toEqual({
        error: "No authoritative IANA zone exists for these coordinates",
        code: "COORDINATES_NO_ZONE",
        field: "destination",
      });
      expect(tripCreate).not.toHaveBeenCalled();
    });

    it("answers coordinates with no known place nearby with a 422 and a stable code", async () => {
      const response = await post(
        body({ source: "coordinates", latitude: 48.8566, longitude: 2.3522 }),
      ).expect(422);

      expect(response.body).toMatchObject({
        code: "DESTINATION_NO_NEARBY_PLACE",
      });
    });

    it("answers an unknown airport code with a 422 and a stable code", async () => {
      const response = await post(
        body({ source: "iata", iataCode: "ZZZ" }),
      ).expect(422);

      expect(response.body).toMatchObject({ code: "IATA_CODE_UNKNOWN" });
    });

    it("answers a reversed date range with a 422, its code and the field at fault", async () => {
      const response = await post({
        ...body({ source: "iata", iataCode: "NRT" }),
        startDate: "2027-06-09",
      }).expect(422);

      expect(response.body).toEqual({
        error: "endDate must be on or after startDate",
        code: "DATE_RANGE_INVALID",
        field: "endDate",
      });
    });

    it("answers a malformed body with a 400, VALIDATION_FAILED and the first field at fault", async () => {
      const response = await post({ title: "" }).expect(400);

      expect(response.body).toEqual({
        error: "Validation failed",
        code: "VALIDATION_FAILED",
        field: "title",
      });
    });
  });

  describe("reads", () => {
    it("lists trips with their participants and destination code in the same answer", async () => {
      await post(body({ source: "iata", iataCode: "NRT" })).expect(201);

      const response = await request(httpServer(app))
        .get("/trips")
        .set("Authorization", "Bearer valid")
        .expect(200);

      expect(response.body).toEqual([
        expect.objectContaining({
          destinationIataCode: "NRT",
          participants: [
            expect.objectContaining({
              role: "owner",
              inviteStatus: "accepted",
            }),
          ],
        }),
      ]);
      expect(tripFindAll).toHaveBeenCalledTimes(1);
      expect(participantFindAll).not.toHaveBeenCalled();
    });
  });

  describe("POST /trips/{id}/participants stays compatible", () => {
    it("accepts the owner participant again, exactly as the current web sends it", async () => {
      const created = await post(
        body({ source: "iata", iataCode: "NRT" }),
      ).expect(201);
      const tripId = (created.body as { id: string }).id;

      const again = await request(httpServer(app))
        .post(`/trips/${tripId}/participants`)
        .set("Authorization", "Bearer valid")
        .send({
          travelerId: TRAVELER_ID,
          role: "owner",
          inviteStatus: "accepted",
        })
        .expect(201);

      expect(again.body).toMatchObject({
        travelerId: TRAVELER_ID,
        role: "owner",
        inviteStatus: "accepted",
      });
      expect(participantCreate).toHaveBeenCalledTimes(1);
    });

    it("still answers 409 for the same traveler with different settings", async () => {
      const created = await post(
        body({ source: "iata", iataCode: "NRT" }),
      ).expect(201);
      const tripId = (created.body as { id: string }).id;

      await request(httpServer(app))
        .post(`/trips/${tripId}/participants`)
        .set("Authorization", "Bearer valid")
        .send({
          travelerId: TRAVELER_ID,
          role: "viewer",
          inviteStatus: "accepted",
        })
        .expect(409);
    });
  });
});
