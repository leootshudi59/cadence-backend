import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import { NotFoundError } from "../domain/errors";
import { dateOnlyToStoredDate } from "../domain/time";
import type { CreateBookingBody, UpdateBookingBody } from "../dtos/booking";
import type {
  BookingRecord,
  IBookingRepository,
} from "../repositories/interfaces/IBookingRepository";
import type { IBookingTravelerRepository } from "../repositories/interfaces/IBookingTravelerRepository";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import type { ITripRepository } from "../repositories/interfaces/ITripRepository";
import type { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import { BookingService } from "./booking.service";
import type { LocationService, ResolvedLocation } from "./location.service";

const TRIP_ID = "30000000-0000-4000-8000-000000000001";
const BOOKING_ID = "60000000-0000-4000-8000-000000000001";
const ANA = "20000000-0000-4000-8000-0000000000a1";
const BEA = "20000000-0000-4000-8000-0000000000b2";
const STRANGER = "20000000-0000-4000-8000-0000000000c3";

const auth = {} as RequestAuth;

const airport: ResolvedLocation = {
  city: "Narita",
  coordinates: { latitude: 35.76, longitude: 140.38 },
  country: "JP",
  ianaZone: "Asia/Tokyo",
  iataCode: "NRT",
  name: "Narita International Airport",
  placeId: "40000000-0000-4000-8000-000000000001",
};
const paris: ResolvedLocation = {
  city: null,
  coordinates: { latitude: 48.8566, longitude: 2.3522 },
  country: null,
  ianaZone: "Europe/Paris",
  iataCode: null,
  name: "48.8566, 2.3522",
  placeId: null,
};

function record(overrides: Partial<BookingRecord> = {}): BookingRecord {
  return {
    id: BOOKING_ID,
    tripId: TRIP_ID,
    type: "ACCOMMODATION",
    title: "Hotel",
    confirmationNumber: null,
    details: { type: "lodging" },
    startAt: dateOnlyToStoredDate("2027-06-01"),
    startPlace: null,
    endPlace: null,
    ...overrides,
  } as BookingRecord;
}

function setup(existing: BookingRecord | null = record()) {
  const transaction = {
    id: "the-one-transaction",
  } as unknown as RlsTransactionClient;
  const execute = vi.fn(
    <T>(
      _auth: RequestAuth,
      operation: (tx: RlsTransactionClient) => Promise<T>,
    ) => operation(transaction),
  );
  const order: string[] = [];
  const bookingRepository = {
    create: vi.fn<IBookingRepository["create"]>((_tx, input) => {
      order.push("booking");
      return Promise.resolve(record({ details: input.details }));
    }),
    delete: vi.fn<IBookingRepository["delete"]>(),
    findAll: vi.fn<IBookingRepository["findAll"]>(),
    findById: vi
      .fn<IBookingRepository["findById"]>()
      .mockResolvedValue(existing),
    findRowsForTrip: vi.fn<IBookingRepository["findRowsForTrip"]>(),
    update: vi.fn<IBookingRepository["update"]>(() => {
      order.push("update");
      return Promise.resolve(existing ?? record());
    }),
  };
  const bookingTravelerRepository = {
    create: vi.fn<IBookingTravelerRepository["create"]>(),
    delete: vi.fn<IBookingTravelerRepository["delete"]>(),
    findAll: vi.fn<IBookingTravelerRepository["findAll"]>(),
    findAllForTrip: vi.fn<IBookingTravelerRepository["findAllForTrip"]>(),
    findById: vi.fn<IBookingTravelerRepository["findById"]>(),
    findByTraveler: vi.fn<IBookingTravelerRepository["findByTraveler"]>(),
    syncForBooking: vi
      .fn<IBookingTravelerRepository["syncForBooking"]>()
      .mockImplementation(() => {
        order.push("assignments");
        return Promise.resolve();
      }),
    update: vi.fn<IBookingTravelerRepository["update"]>(),
  };
  const participantRepository = {
    create: vi.fn<IParticipantRepository["create"]>(),
    delete: vi.fn<IParticipantRepository["delete"]>(),
    findAll: vi
      .fn<IParticipantRepository["findAll"]>()
      .mockResolvedValue([{ travelerId: ANA }, { travelerId: BEA }] as Awaited<
        ReturnType<IParticipantRepository["findAll"]>
      >),
    findById: vi.fn<IParticipantRepository["findById"]>(),
    findByTraveler: vi.fn<IParticipantRepository["findByTraveler"]>(),
    update: vi.fn<IParticipantRepository["update"]>(),
  };
  const tripRepository = {
    create: vi.fn<ITripRepository["create"]>(),
    delete: vi.fn<ITripRepository["delete"]>(),
    findAll: vi.fn<ITripRepository["findAll"]>(),
    findById: vi.fn<ITripRepository["findById"]>(),
    findParticipantDisplayNames:
      vi.fn<ITripRepository["findParticipantDisplayNames"]>(),
    findRowById: vi
      .fn<ITripRepository["findRowById"]>()
      .mockResolvedValue({ id: TRIP_ID } as Awaited<
        ReturnType<ITripRepository["findRowById"]>
      >),
    update: vi.fn<ITripRepository["update"]>(),
  };
  const locationService = {
    resolve: vi.fn<
      (
        tx: unknown,
        locator: { source: string },
        field?: string,
      ) => Promise<ResolvedLocation>
    >((_tx, locator) =>
      Promise.resolve(locator.source === "coordinates" ? paris : airport),
    ),
  };
  const service = new BookingService(
    bookingRepository,
    bookingTravelerRepository,
    participantRepository,
    tripRepository,
    locationService as unknown as LocationService,
    { execute } as unknown as RlsUnitOfWork,
  );

  return {
    bookingRepository,
    bookingTravelerRepository,
    execute,
    locationService,
    order,
    participantRepository,
    service,
    transaction,
    tripRepository,
  };
}

const iata = { source: "iata", iataCode: "NRT" } as const;
const lodging = (
  extra: Partial<CreateBookingBody> = {},
): CreateBookingBody => ({
  title: "Hotel",
  status: "confirmed",
  verificationStatus: "verified",
  details: { type: "lodging" },
  schedule: {
    start: { local: "2027-06-01T15:00", location: iata },
    end: { local: "2027-06-04T11:00", location: iata },
  },
  travelers: [{ travelerId: ANA }, { travelerId: BEA, seat: "A1" }],
  ...extra,
});

const flightDetails = (travelerIds: (string | null)[]) => ({
  type: "flight" as const,
  segments: [
    {
      airlineName: "Finnair",
      carrierCode: "AY",
      flightNumber: "1573",
      departure: { iataCode: "CDG", local: "2027-06-01T10:00" },
      arrival: { iataCode: "NRT", local: "2027-06-02T08:00" },
      travelers: travelerIds.map((travelerId) => ({ travelerId, seat: "12A" })),
    },
  ],
});

/** A flight as it is stored: the input plus the airports' resolved names and zones. */
function storedFlight(travelerIds: string[]) {
  const input = flightDetails(travelerIds);
  const segment = input.segments[0] as (typeof input.segments)[number];

  return {
    ...input,
    segments: [
      {
        ...segment,
        departure: {
          ...segment.departure,
          airportName: "CDG",
          city: "Paris",
          ianaZone: "Europe/Paris",
        },
        arrival: {
          ...segment.arrival,
          airportName: "NRT",
          city: "Narita",
          ianaZone: "Asia/Tokyo",
        },
      },
    ],
  };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("BookingService.create", () => {
  it("creates the booking and its assignments in the SAME transaction, the booking first", async () => {
    const {
      bookingRepository,
      bookingTravelerRepository,
      execute,
      order,
      service,
      transaction,
    } = setup();

    await service.create(auth, TRIP_ID, lodging());

    expect(execute).toHaveBeenCalledTimes(1);
    expect(bookingRepository.create.mock.calls[0]?.[0]).toBe(transaction);
    const [syncTransaction, bookingId, travelers] =
      bookingTravelerRepository.syncForBooking.mock.calls[0] ?? [];
    expect(syncTransaction).toBe(transaction);
    expect(bookingId).toBe(BOOKING_ID);
    expect(travelers).toEqual([
      { travelerId: ANA, seat: null, ticketNumber: null },
      { travelerId: BEA, seat: "A1", ticketNumber: null },
    ]);
    expect(order).toEqual(["booking", "assignments"]);
  });

  it("lets a failing assignment fail the whole call, so the transaction rolls the booking back", async () => {
    const { bookingTravelerRepository, service } = setup();
    bookingTravelerRepository.syncForBooking.mockRejectedValue(
      new Error("assignment failed"),
    );

    await expect(service.create(auth, TRIP_ID, lodging())).rejects.toThrow(
      "assignment failed",
    );
  });

  it.each([
    ["omitted", undefined],
    ["empty", []],
  ])(
    "refuses a non-flight whose travelers are %s with TRAVELERS_REQUIRED, writing nothing",
    async (_label, travelers) => {
      const { bookingRepository, bookingTravelerRepository, service } = setup();

      const error = await failure(
        service.create(auth, TRIP_ID, lodging({ travelers })),
      );

      expect(error).toMatchObject({
        code: "TRAVELERS_REQUIRED",
        field: "travelers",
      });
      expect(bookingRepository.create).not.toHaveBeenCalled();
      expect(bookingTravelerRepository.syncForBooking).not.toHaveBeenCalled();
    },
  );

  it("refuses a flight with nobody in its segments", async () => {
    const { bookingRepository, service } = setup();

    const error = await failure(
      service.create(auth, TRIP_ID, {
        title: "Flight",
        status: "confirmed",
        verificationStatus: "verified",
        details: flightDetails([null]),
      }),
    );

    expect(error).toMatchObject({
      code: "TRAVELERS_REQUIRED",
      field: "details.segments",
    });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it("takes a flight's travelers from its segments", async () => {
    const { bookingTravelerRepository, service } = setup();

    await service.create(auth, TRIP_ID, {
      title: "Flight",
      status: "confirmed",
      verificationStatus: "verified",
      details: flightDetails([ANA, BEA]),
    });

    expect(bookingTravelerRepository.syncForBooking.mock.calls[0]?.[2]).toEqual(
      [
        { travelerId: ANA, seat: "12A" },
        { travelerId: BEA, seat: "12A" },
      ],
    );
  });

  it("refuses `travelers` next to a flight's segments", async () => {
    const { bookingRepository, service } = setup();

    const error = await failure(
      service.create(auth, TRIP_ID, {
        title: "Flight",
        status: "confirmed",
        verificationStatus: "verified",
        details: flightDetails([ANA]),
        travelers: [{ travelerId: BEA }],
      }),
    );

    expect(error).toMatchObject({
      code: "TRAVELERS_NOT_ALLOWED_FOR_FLIGHT",
      field: "travelers",
    });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it("refuses the same traveler twice, naming the repeated entry", async () => {
    const { service } = setup();

    const error = await failure(
      service.create(
        auth,
        TRIP_ID,
        lodging({ travelers: [{ travelerId: ANA }, { travelerId: ANA }] }),
      ),
    );

    expect(error).toMatchObject({
      code: "TRAVELER_DUPLICATED",
      field: "travelers[1].travelerId",
    });
  });

  it("refuses a traveler who is not on the trip, naming it, before writing", async () => {
    const { bookingRepository, service } = setup();

    const error = await failure(
      service.create(
        auth,
        TRIP_ID,
        lodging({ travelers: [{ travelerId: ANA }, { travelerId: STRANGER }] }),
      ),
    );

    expect(error).toMatchObject({
      code: "TRAVELER_NOT_ON_TRIP",
      field: "travelers[1].travelerId",
    });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it("names a flight traveler who is not on the trip by their place in the segments", async () => {
    const { service } = setup();

    const error = await failure(
      service.create(auth, TRIP_ID, {
        title: "Flight",
        status: "confirmed",
        verificationStatus: "verified",
        details: flightDetails([ANA, STRANGER]),
      }),
    );

    expect(error).toMatchObject({
      code: "TRAVELER_NOT_ON_TRIP",
      field: "details.segments[0].travelers[1].travelerId",
    });
  });

  it("answers a trip that does not exist or is not visible with a 404, not a database failure", async () => {
    const { bookingRepository, service, tripRepository } = setup();
    tripRepository.findRowById.mockResolvedValue(null);

    const error = await failure(service.create(auth, TRIP_ID, lodging()));

    expect(error).toBeInstanceOf(NotFoundError);
    expect(error).toMatchObject({ code: "TRIP_NOT_FOUND" });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it("refuses a confirmation number that differs from the flight's reference, naming it", async () => {
    const { service } = setup();

    const error = await failure(
      service.create(auth, TRIP_ID, {
        title: "Flight",
        status: "confirmed",
        verificationStatus: "verified",
        confirmationNumber: "AAAAAA",
        details: { ...flightDetails([ANA]), bookingReference: "BBBBBB" },
      }),
    );

    expect(error).toMatchObject({
      code: "CONFIRMATION_NUMBER_MISMATCH",
      field: "confirmationNumber",
    });
  });

  describe("where the locations are", () => {
    it("tells the location service where each locator sits, so a failure names its field", async () => {
      const { locationService, service } = setup();

      await service.create(auth, TRIP_ID, lodging());

      expect(locationService.resolve.mock.calls.map((call) => call[2])).toEqual(
        ["schedule.start.location", "schedule.end.location"],
      );
    });

    it("keeps the coordinates of an endpoint located by coordinates no place exists for", async () => {
      const { bookingRepository, service } = setup();

      await service.create(
        auth,
        TRIP_ID,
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
            end: { local: "2027-06-04T11:00", location: iata },
          },
        }),
      );

      const stored = bookingRepository.create.mock.calls[0]?.[1].details;
      expect(stored).toEqual({
        type: "lodging",
        // only the start: the end is an airport, whose own place is read instead
        coordinates: { start: { latitude: 48.8566, longitude: 2.3522 } },
      });
    });

    it("keeps no coordinates when every endpoint is a place", async () => {
      const { bookingRepository, service } = setup();

      await service.create(auth, TRIP_ID, lodging());

      expect(bookingRepository.create.mock.calls[0]?.[1].details).toEqual({
        type: "lodging",
      });
    });
  });
});

describe("BookingService.update keeps assignments", () => {
  const patch = (body: Partial<UpdateBookingBody>) => body as UpdateBookingBody;

  it.each([
    ["a title", { title: "New title" }],
    ["a status", { status: "cancelled" }],
    ["the details of a non-flight", { details: { type: "lodging" } }],
    [
      "the schedule of a non-flight",
      {
        schedule: {
          start: { local: "2027-06-02T15:00", location: iata },
          end: { local: "2027-06-05T11:00", location: iata },
        },
      },
    ],
    [
      "details AND schedule of a non-flight",
      {
        details: { type: "lodging" },
        schedule: { start: { local: "2027-06-02T15:00", location: iata } },
      },
    ],
  ])(
    "never touches the assignments when it changes %s",
    async (_what, body) => {
      const { bookingRepository, bookingTravelerRepository, service } = setup();

      await service.update(
        auth,
        TRIP_ID,
        BOOKING_ID,
        patch(body as Partial<UpdateBookingBody>),
      );

      expect(bookingRepository.update).toHaveBeenCalledTimes(1);
      expect(bookingTravelerRepository.syncForBooking).not.toHaveBeenCalled();
    },
  );

  it("changes them only when the request sends them, validated as on creation, in the same transaction", async () => {
    const { bookingTravelerRepository, order, service, transaction } = setup();

    await service.update(
      auth,
      TRIP_ID,
      BOOKING_ID,
      patch({ travelers: [{ travelerId: BEA, seat: "B2" }] }),
    );

    const [syncTransaction, id, travelers] =
      bookingTravelerRepository.syncForBooking.mock.calls[0] ?? [];
    expect(syncTransaction).toBe(transaction);
    expect(id).toBe(BOOKING_ID);
    expect(travelers).toEqual([
      { travelerId: BEA, seat: "B2", ticketNumber: null },
    ]);
    // Only the assignments change: the booking's own row is not written.
    expect(order).toEqual(["assignments"]);
  });

  it("writes the row first, then the assignments, when both change", async () => {
    const { order, service } = setup();

    await service.update(
      auth,
      TRIP_ID,
      BOOKING_ID,
      patch({ title: "Renamed", travelers: [{ travelerId: BEA }] }),
    );

    expect(order).toEqual(["update", "assignments"]);
  });

  it.each([
    ["an empty list", [], "TRAVELERS_REQUIRED"],
    [
      "a traveler twice",
      [{ travelerId: ANA }, { travelerId: ANA }],
      "TRAVELER_DUPLICATED",
    ],
    ["a stranger", [{ travelerId: STRANGER }], "TRAVELER_NOT_ON_TRIP"],
  ])("refuses %s", async (_what, travelers, code) => {
    const { bookingRepository, bookingTravelerRepository, service } = setup();

    const error = await failure(
      service.update(auth, TRIP_ID, BOOKING_ID, patch({ travelers })),
    );

    expect(error).toMatchObject({ code });
    expect(bookingRepository.update).not.toHaveBeenCalled();
    expect(bookingTravelerRepository.syncForBooking).not.toHaveBeenCalled();
  });

  it("derives a flight's assignments from the segments it sends", async () => {
    const { bookingTravelerRepository, service } = setup(
      record({ type: "FLIGHT", details: storedFlight([ANA]) }),
    );

    await service.update(
      auth,
      TRIP_ID,
      BOOKING_ID,
      patch({ details: flightDetails([ANA, BEA]) }),
    );

    expect(bookingTravelerRepository.syncForBooking.mock.calls[0]?.[2]).toEqual(
      [
        { travelerId: ANA, seat: "12A" },
        { travelerId: BEA, seat: "12A" },
      ],
    );
  });

  it("refuses `travelers` for a flight, whether or not its segments are sent", async () => {
    const { service } = setup(
      record({ type: "FLIGHT", details: storedFlight([ANA]) }),
    );

    for (const body of [
      { travelers: [{ travelerId: BEA }] },
      { details: flightDetails([ANA]), travelers: [{ travelerId: BEA }] },
    ]) {
      expect(
        await failure(
          service.update(
            auth,
            TRIP_ID,
            BOOKING_ID,
            patch(body as Partial<UpdateBookingBody>),
          ),
        ),
      ).toMatchObject({ code: "TRAVELERS_NOT_ALLOWED_FOR_FLIGHT" });
    }
  });

  it("recomputes the kept coordinates when the schedule changes and keeps them when only details change", async () => {
    const { bookingRepository, service } = setup(
      record({
        details: {
          type: "lodging",
          coordinates: { start: { latitude: 1, longitude: 2 } },
        },
      }),
    );

    await service.update(
      auth,
      TRIP_ID,
      BOOKING_ID,
      patch({ details: { type: "lodging" } }),
    );
    expect(bookingRepository.update.mock.calls[0]?.[3].details).toEqual({
      type: "lodging",
      coordinates: { start: { latitude: 1, longitude: 2 } },
    });

    await service.update(
      auth,
      TRIP_ID,
      BOOKING_ID,
      patch({
        schedule: {
          start: {
            local: "2027-06-02T15:00",
            location: {
              source: "coordinates",
              latitude: 48.8566,
              longitude: 2.3522,
            },
          },
        },
      }),
    );
    expect(bookingRepository.update.mock.calls[1]?.[3].details).toEqual({
      type: "lodging",
      coordinates: { start: { latitude: 48.8566, longitude: 2.3522 } },
    });

    await service.update(
      auth,
      TRIP_ID,
      BOOKING_ID,
      patch({
        schedule: { start: { local: "2027-06-02T15:00", location: iata } },
      }),
    );
    expect(bookingRepository.update.mock.calls[2]?.[3].details).toEqual({
      type: "lodging",
    });
  });
});
