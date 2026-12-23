import { describe, expect, it, vi } from "vitest";
import { NotFoundError } from "../domain/errors";
import {
  createInstant,
  dateOnlyToStoredDate,
  localDateTimeToStoredDate,
} from "../domain/time";
import type { Booking, Trip } from "../generated/prisma/client";
import type { IBookingRepository } from "../repositories/interfaces/IBookingRepository";
import type { IBookingTravelerRepository } from "../repositories/interfaces/IBookingTravelerRepository";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import type { ITripRepository } from "../repositories/interfaces/ITripRepository";
import type { RlsTransactionClient } from "../repositories/types";
import { TripEvaluationContextLoader } from "./trip-evaluation-context.loader";

const transaction = {} as RlsTransactionClient;
const now = createInstant({ local: "2026-11-01T09:00", ianaZone: "UTC" });

function utc(local: string) {
  return localDateTimeToStoredDate({ local, ianaZone: "UTC" });
}

const trip = {
  id: "trip-1",
  ownerId: "owner-1",
  title: "Tokyo",
  destinationCity: "Tokyo",
  destinationCountry: "JP",
  placeId: null,
  ianaZone: "Asia/Tokyo",
  startDate: dateOnlyToStoredDate("2026-12-05"),
  endDate: dateOnlyToStoredDate("2026-12-12"),
  status: "PLANNED",
  budgetAmount: null,
  budgetCurrency: null,
  baseCurrency: "EUR",
  coverImageUrl: null,
  createdAt: utc("2026-11-01T00:00"),
  updatedAt: utc("2026-11-01T00:00"),
} satisfies Trip;

function bookingRow(index: number): Booking {
  return {
    id: `booking-${String(index)}`,
    tripId: "trip-1",
    type: "ACTIVITY",
    title: `Booking ${String(index)}`,
    providerName: null,
    confirmationNumber: null,
    status: "CONFIRMED",
    startAt: utc("2026-12-06T01:00"),
    startIanaZone: "Asia/Tokyo",
    startPlaceId: null,
    endAt: null,
    endIanaZone: null,
    endPlaceId: null,
    details: {},
    verificationStatus: "VERIFIED",
    extractionConfidence: null,
    rawIngestionId: null,
    createdAt: utc("2026-11-01T00:00"),
    updatedAt: utc("2026-11-01T00:00"),
  };
}

function setup(options: { visible?: boolean; bookingCount?: number } = {}) {
  const { visible = true, bookingCount = 1 } = options;

  const tripRepository = {
    create: vi.fn<ITripRepository["create"]>(),
    delete: vi.fn<ITripRepository["delete"]>(),
    findAll: vi.fn<ITripRepository["findAll"]>(),
    findById: vi.fn<ITripRepository["findById"]>(),
    findParticipantDisplayNames:
      vi.fn<ITripRepository["findParticipantDisplayNames"]>(),
    findRowById: vi
      .fn<ITripRepository["findRowById"]>()
      .mockResolvedValue(visible ? trip : null),
    update: vi.fn<ITripRepository["update"]>(),
  };
  const participantRepository = {
    create: vi.fn<IParticipantRepository["create"]>(),
    delete: vi.fn<IParticipantRepository["delete"]>(),
    findAll: vi.fn<IParticipantRepository["findAll"]>().mockResolvedValue([]),
    findById: vi.fn<IParticipantRepository["findById"]>(),
    findByTraveler: vi.fn<IParticipantRepository["findByTraveler"]>(),
    update: vi.fn<IParticipantRepository["update"]>(),
  };
  const bookingRepository = {
    create: vi.fn<IBookingRepository["create"]>(),
    delete: vi.fn<IBookingRepository["delete"]>(),
    findAll: vi.fn<IBookingRepository["findAll"]>(),
    findRowsForTrip: vi
      .fn<IBookingRepository["findRowsForTrip"]>()
      .mockResolvedValue(
        Array.from({ length: bookingCount }, (_, index) => bookingRow(index)),
      ),
    findById: vi.fn<IBookingRepository["findById"]>(),
    update: vi.fn<IBookingRepository["update"]>(),
  };
  const bookingTravelerRepository = {
    create: vi.fn<IBookingTravelerRepository["create"]>(),
    delete: vi.fn<IBookingTravelerRepository["delete"]>(),
    findAll: vi.fn<IBookingTravelerRepository["findAll"]>(),
    findAllForTrip: vi
      .fn<IBookingTravelerRepository["findAllForTrip"]>()
      .mockResolvedValue([]),
    findById: vi.fn<IBookingTravelerRepository["findById"]>(),
    findByTraveler: vi.fn<IBookingTravelerRepository["findByTraveler"]>(),
    syncForBooking: vi.fn<IBookingTravelerRepository["syncForBooking"]>(),
    update: vi.fn<IBookingTravelerRepository["update"]>(),
  };

  const loader = new TripEvaluationContextLoader(
    tripRepository,
    participantRepository,
    bookingRepository,
    bookingTravelerRepository,
  );

  const allCalls = () =>
    [
      ...Object.values(tripRepository),
      ...Object.values(participantRepository),
      ...Object.values(bookingRepository),
      ...Object.values(bookingTravelerRepository),
    ].reduce((total, mock) => total + mock.mock.calls.length, 0);

  return {
    allCalls,
    bookingRepository,
    bookingTravelerRepository,
    loader,
    participantRepository,
    tripRepository,
  };
}

describe("TripEvaluationContextLoader", () => {
  it("loads the whole context with one read per table, inside the given transaction", async () => {
    const {
      bookingRepository,
      bookingTravelerRepository,
      loader,
      participantRepository,
      tripRepository,
    } = setup();

    const context = await loader.load(transaction, "trip-1", now);

    expect(context.trip.id).toBe("trip-1");
    expect(context.bookings).toHaveLength(1);
    expect(context.now).toBe(now);

    expect(tripRepository.findRowById).toHaveBeenCalledExactlyOnceWith(
      transaction,
      "trip-1",
    );
    expect(participantRepository.findAll).toHaveBeenCalledExactlyOnceWith(
      transaction,
      "trip-1",
    );
    expect(bookingRepository.findRowsForTrip).toHaveBeenCalledExactlyOnceWith(
      transaction,
      "trip-1",
    );
    expect(
      bookingTravelerRepository.findAllForTrip,
    ).toHaveBeenCalledExactlyOnceWith(transaction, "trip-1");
  });

  it.each([0, 1, 5, 50, 500])(
    "issues exactly four reads for a trip with %i bookings (no N+1)",
    async (bookingCount) => {
      const {
        allCalls,
        bookingRepository,
        bookingTravelerRepository,
        loader,
        participantRepository,
        tripRepository,
      } = setup({ bookingCount });

      const context = await loader.load(transaction, "trip-1", now);

      expect(context.bookings).toHaveLength(bookingCount);
      expect(allCalls()).toBe(4);
      expect(tripRepository.findRowById).toHaveBeenCalledTimes(1);
      expect(participantRepository.findAll).toHaveBeenCalledTimes(1);
      expect(bookingRepository.findRowsForTrip).toHaveBeenCalledTimes(1);
      expect(bookingTravelerRepository.findAllForTrip).toHaveBeenCalledTimes(1);
    },
  );

  it("never asks for booking travelers one booking at a time", async () => {
    const { bookingTravelerRepository, loader } = setup({ bookingCount: 20 });

    await loader.load(transaction, "trip-1", now);

    expect(bookingTravelerRepository.findAll).not.toHaveBeenCalled();
  });

  it("throws the same NotFoundError for a missing or hidden trip and reads nothing else", async () => {
    const { allCalls, loader, tripRepository } = setup({ visible: false });

    await expect(loader.load(transaction, "trip-1", now)).rejects.toThrow(
      new NotFoundError("Trip"),
    );

    expect(tripRepository.findRowById).toHaveBeenCalledTimes(1);
    expect(allCalls()).toBe(1);
  });
});
