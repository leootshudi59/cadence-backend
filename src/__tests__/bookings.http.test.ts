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
  BOOKING_REPOSITORY,
  BOOKING_TRAVELER_REPOSITORY,
  IDENTITY_REPOSITORY,
  LOCATION_REPOSITORY,
  PARTICIPANT_REPOSITORY,
  TRIP_REPOSITORY,
} from "../constants/repository-tokens.constants";
import { dateOnlyToStoredDate } from "../domain/time";
import { Prisma } from "../generated/prisma";
import type { BookingTraveler, Place } from "../generated/prisma/client";
import type {
  BookingRecord,
  IBookingRepository,
} from "../repositories/interfaces/IBookingRepository";
import type { IBookingTravelerRepository } from "../repositories/interfaces/IBookingTravelerRepository";
import type { ILocationRepository } from "../repositories/interfaces/ILocationRepository";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import type { ITripRepository } from "../repositories/interfaces/ITripRepository";
import { PrismaService } from "../repositories/prisma.service";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";

/*
 * The booking routes through the real guard, validation pipe, serializer and
 * exception filter, with only the repositories faked: the HTTP contract of
 * atomic travelers, kept assignments, coordinates and the structured errors.
 */

const ACCOUNT_ID = "10000000-0000-4000-8000-000000000001";
const TRIP_ID = "30000000-0000-4000-8000-000000000001";
const BOOKING_ID = "60000000-0000-4000-8000-000000000001";
const ANA = "20000000-0000-4000-8000-0000000000a1";
const BEA = "20000000-0000-4000-8000-0000000000b2";
const NARITA_ID = "40000000-0000-4000-8000-000000000001";
const claims: VerifiedSupabaseClaims = {
  aud: "authenticated",
  exp: 4_102_444_800,
  iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
  role: "authenticated",
  sub: ACCOUNT_ID,
};
const narita = {
  id: NARITA_ID,
  name: "Narita International Airport",
  city: "Narita",
  country: "JP",
  ianaZone: "Asia/Tokyo",
  iataCode: "NRT",
  category: "AIRPORT",
  lat: new Prisma.Decimal(35.76),
  lng: new Prisma.Decimal(140.38),
} as Place;

const server = (app: INestApplication): Server => app.getHttpServer() as Server;

describe("bookings over HTTP", () => {
  let app: NestExpressApplication;
  let stored: BookingRecord | null = null;
  let tripExists = true;

  const syncForBooking = vi.fn<IBookingTravelerRepository["syncForBooking"]>();
  const bookingCreate = vi.fn<IBookingRepository["create"]>((_tx, input) => {
    stored = {
      id: BOOKING_ID,
      ...input,
      type: "ACCOMMODATION",
      status: "CONFIRMED",
      verificationStatus: "VERIFIED",
      createdAt: dateOnlyToStoredDate("2026-12-18"),
      updatedAt: dateOnlyToStoredDate("2026-12-18"),
      startPlace: input.startPlaceId === null ? null : narita,
      endPlace: input.endPlaceId === null ? null : narita,
    } as unknown as BookingRecord;
    return Promise.resolve(stored);
  });
  const bookingUpdate = vi.fn<IBookingRepository["update"]>(() =>
    Promise.resolve(stored),
  );
  const bookingTravelerCreate = vi.fn<IBookingTravelerRepository["create"]>();
  const existingAssignment = {
    id: "70000000-0000-4000-8000-000000000001",
    bookingId: BOOKING_ID,
    travelerId: ANA,
    seat: null,
    ticketNumber: null,
  } as BookingTraveler;

  const bookingRepository: IBookingRepository = {
    create: bookingCreate,
    delete: vi.fn<IBookingRepository["delete"]>(),
    findAll: vi.fn<IBookingRepository["findAll"]>(),
    findById: vi.fn<IBookingRepository["findById"]>(() =>
      Promise.resolve(stored),
    ),
    findRowsForTrip: vi.fn<IBookingRepository["findRowsForTrip"]>(),
    update: bookingUpdate,
  };
  const bookingTravelerRepository: IBookingTravelerRepository = {
    create: bookingTravelerCreate,
    delete: vi.fn<IBookingTravelerRepository["delete"]>(),
    findAll: vi.fn<IBookingTravelerRepository["findAll"]>(),
    findAllForTrip: vi.fn<IBookingTravelerRepository["findAllForTrip"]>(),
    findById: vi.fn<IBookingTravelerRepository["findById"]>(),
    findByTraveler: vi.fn<IBookingTravelerRepository["findByTraveler"]>(() =>
      Promise.resolve(existingAssignment),
    ),
    syncForBooking,
    update: vi.fn<IBookingTravelerRepository["update"]>(),
  };
  const participantRepository: IParticipantRepository = {
    create: vi.fn<IParticipantRepository["create"]>(),
    delete: vi.fn<IParticipantRepository["delete"]>(),
    findAll: vi.fn<IParticipantRepository["findAll"]>(() =>
      Promise.resolve([{ travelerId: ANA }, { travelerId: BEA }] as never),
    ),
    findById: vi.fn<IParticipantRepository["findById"]>(),
    findByTraveler: vi.fn<IParticipantRepository["findByTraveler"]>(),
    update: vi.fn<IParticipantRepository["update"]>(),
  };
  const tripRepository: ITripRepository = {
    create: vi.fn<ITripRepository["create"]>(),
    delete: vi.fn<ITripRepository["delete"]>(),
    findAll: vi.fn<ITripRepository["findAll"]>(),
    findById: vi.fn<ITripRepository["findById"]>(),
    findParticipantDisplayNames:
      vi.fn<ITripRepository["findParticipantDisplayNames"]>(),
    findRowById: vi.fn<ITripRepository["findRowById"]>(() =>
      Promise.resolve(tripExists ? ({ id: TRIP_ID } as never) : null),
    ),
    update: vi.fn<ITripRepository["update"]>(),
  };
  const locationRepository: ILocationRepository = {
    findByCoordinates: vi.fn<ILocationRepository["findByCoordinates"]>(() =>
      Promise.resolve(null),
    ),
    findByIataCode: vi.fn<ILocationRepository["findByIataCode"]>((_tx, code) =>
      Promise.resolve(code === "NRT" ? narita : null),
    ),
    findNearestPlace: vi.fn<ILocationRepository["findNearestPlace"]>(() =>
      Promise.resolve(null),
    ),
  };

  const asCaller = (test: request.Test) =>
    test.set("Authorization", "Bearer valid");
  const post = (path: string, body: object) =>
    asCaller(request(server(app)).post(path)).send(body);
  const patch = (path: string, body: object) =>
    asCaller(request(server(app)).patch(path)).send(body);

  const iata = { source: "iata", iataCode: "NRT" };
  const lodging = (extra: object = {}) => ({
    title: "Hotel",
    details: { type: "lodging" },
    schedule: {
      start: { local: "2027-06-01T15:00", location: iata },
      end: { local: "2027-06-04T11:00", location: iata },
    },
    travelers: [{ travelerId: ANA }, { travelerId: BEA }],
    ...extra,
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(RlsUnitOfWork)
      .useValue({
        execute: (_a: unknown, op: (tx: object) => Promise<unknown>) => op({}),
        executeWithVerifiedClaims: (
          _c: unknown,
          op: (tx: object) => Promise<unknown>,
        ) => op({}),
      })
      .overrideProvider(IDENTITY_REPOSITORY)
      .useValue({ findCurrentTravelerProfileId: () => Promise.resolve(ANA) })
      .overrideProvider(SupabaseJwtVerifier)
      .useValue({
        verify: (token: string) =>
          token === "valid"
            ? Promise.resolve(claims)
            : Promise.reject(new Error("bad")),
      })
      .overrideProvider(BOOKING_REPOSITORY)
      .useValue(bookingRepository)
      .overrideProvider(BOOKING_TRAVELER_REPOSITORY)
      .useValue(bookingTravelerRepository)
      .overrideProvider(PARTICIPANT_REPOSITORY)
      .useValue(participantRepository)
      .overrideProvider(TRIP_REPOSITORY)
      .useValue(tripRepository)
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
    stored = null;
    tripExists = true;
    vi.clearAllMocks();
  });

  describe("POST /trips/{id}/bookings", () => {
    it("creates a lodging with its travelers in one call and shows where it is", async () => {
      const response = await post(
        `/trips/${TRIP_ID}/bookings`,
        lodging(),
      ).expect(201);

      expect(response.body).toMatchObject({
        type: "lodging",
        startPlaceId: NARITA_ID,
        startCoordinates: { latitude: 35.76, longitude: 140.38 },
        endCoordinates: { latitude: 35.76, longitude: 140.38 },
        details: { type: "lodging" },
      });
      expect(syncForBooking).toHaveBeenCalledTimes(1);
      expect(
        syncForBooking.mock.calls[0]?.[2].map((t) => t.travelerId),
      ).toEqual([ANA, BEA]);
    });

    it("accepts arbitrary coordinates, shows them back and keeps them out of details", async () => {
      const response = await post(
        `/trips/${TRIP_ID}/bookings`,
        lodging({
          schedule: {
            start: {
              local: "2027-06-01T15:00",
              location: {
                source: "coordinates",
                latitude: 48.8566,
                longitude: 2.3522,
              },
            },
          },
        }),
      ).expect(201);

      expect(response.body).toMatchObject({
        startIanaZone: "Europe/Paris",
        startPlaceId: null,
        startCoordinates: { latitude: 48.8566, longitude: 2.3522 },
        endCoordinates: null,
        details: { type: "lodging" },
      });
    });

    it.each([
      ["omitted", undefined],
      ["empty", []],
    ])(
      "answers 400 TRAVELERS_REQUIRED, with the field, when travelers are %s",
      async (_label, travelers) => {
        const response = await post(
          `/trips/${TRIP_ID}/bookings`,
          lodging({ travelers }),
        ).expect(400);

        expect(response.body).toEqual({
          error: "A booking needs at least one traveler",
          code: "TRAVELERS_REQUIRED",
          field: "travelers",
        });
        expect(bookingCreate).not.toHaveBeenCalled();
      },
    );

    it("answers 404 TRIP_NOT_FOUND for a trip that does not exist, not a 500", async () => {
      tripExists = false;

      const response = await post(
        `/trips/${TRIP_ID}/bookings`,
        lodging(),
      ).expect(404);

      expect(response.body).toEqual({
        error: "Trip not found",
        code: "TRIP_NOT_FOUND",
      });
    });

    it("answers 422 with the code and the exact field of an unknown airport code", async () => {
      const response = await post(
        `/trips/${TRIP_ID}/bookings`,
        lodging({
          schedule: {
            start: {
              local: "2027-06-01T15:00",
              location: { source: "iata", iataCode: "ZZZ" },
            },
          },
        }),
      ).expect(422);

      expect(response.body).toMatchObject({
        code: "IATA_CODE_UNKNOWN",
        field: "schedule.start.location.iataCode",
      });
    });

    it("answers 422 TRAVELER_NOT_ON_TRIP naming the traveler", async () => {
      const response = await post(
        `/trips/${TRIP_ID}/bookings`,
        lodging({
          travelers: [
            { travelerId: ANA },
            { travelerId: "20000000-0000-4000-8000-0000000000c3" },
          ],
        }),
      ).expect(422);

      expect(response.body).toMatchObject({
        code: "TRAVELER_NOT_ON_TRIP",
        field: "travelers[1].travelerId",
      });
    });

    it("answers 400 VALIDATION_FAILED with the path of the first invalid input and no internals", async () => {
      const response = await post(
        `/trips/${TRIP_ID}/bookings`,
        lodging({
          schedule: { start: { local: "tomorrow", location: iata } },
        }),
      ).expect(400);

      expect(response.body).toEqual({
        error: "Validation failed",
        code: "VALIDATION_FAILED",
        field: "schedule.start.local",
      });
    });
  });

  describe("PATCH /trips/{id}/bookings/{id} keeps assignments", () => {
    beforeEach(async () => {
      await post(`/trips/${TRIP_ID}/bookings`, lodging()).expect(201);
      syncForBooking.mockClear();
    });

    it.each([
      ["a title", { title: "Renamed" }],
      ["the details", { details: { type: "lodging" } }],
      [
        "the schedule",
        { schedule: { start: { local: "2027-06-02T15:00", location: iata } } },
      ],
    ])(
      "changing %s leaves who the booking is for alone",
      async (_what, body) => {
        await patch(`/trips/${TRIP_ID}/bookings/${BOOKING_ID}`, body).expect(
          200,
        );

        expect(syncForBooking).not.toHaveBeenCalled();
      },
    );

    it("changes them only when the request sends them", async () => {
      await patch(`/trips/${TRIP_ID}/bookings/${BOOKING_ID}`, {
        travelers: [{ travelerId: BEA }],
      }).expect(200);

      expect(syncForBooking).toHaveBeenCalledTimes(1);
      expect(
        syncForBooking.mock.calls[0]?.[2].map((t) => t.travelerId),
      ).toEqual([BEA]);
    });

    it("refuses an empty list rather than leaving nobody on the booking", async () => {
      const response = await patch(`/trips/${TRIP_ID}/bookings/${BOOKING_ID}`, {
        travelers: [],
      }).expect(400);

      expect(response.body).toMatchObject({
        code: "TRAVELERS_REQUIRED",
        field: "travelers",
      });
    });
  });

  describe("POST /bookings/{id}/travelers stays compatible", () => {
    it("returns the existing assignment for an identical request instead of failing", async () => {
      const response = await post(`/bookings/${BOOKING_ID}/travelers`, {
        travelerId: ANA,
      }).expect(201);

      expect(response.body).toMatchObject({ travelerId: ANA, seat: null });
      expect(bookingTravelerCreate).not.toHaveBeenCalled();
    });

    it("answers 409 TRAVELER_ALREADY_ASSIGNED, with its field, when the request differs", async () => {
      const response = await post(`/bookings/${BOOKING_ID}/travelers`, {
        travelerId: ANA,
        seat: "12A",
      }).expect(409);

      expect(response.body).toMatchObject({
        code: "TRAVELER_ALREADY_ASSIGNED",
        field: "travelerId",
      });
    });
  });
});
