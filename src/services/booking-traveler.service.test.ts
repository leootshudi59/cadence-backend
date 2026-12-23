import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import type { BookingTraveler } from "../generated/prisma/client";
import type { IBookingTravelerRepository } from "../repositories/interfaces/IBookingTravelerRepository";
import type { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import { BookingTravelerService } from "./booking-traveler.service";

const BOOKING_ID = "60000000-0000-4000-8000-000000000001";
const TRAVELER_ID = "20000000-0000-4000-8000-0000000000a1";

const existing = {
  id: "70000000-0000-4000-8000-000000000001",
  bookingId: BOOKING_ID,
  travelerId: TRAVELER_ID,
  seat: null,
  ticketNumber: null,
} as BookingTraveler;

function setup(found: BookingTraveler | null) {
  const repository = {
    create: vi
      .fn<IBookingTravelerRepository["create"]>()
      .mockResolvedValue(existing),
    delete: vi.fn<IBookingTravelerRepository["delete"]>(),
    findAll: vi.fn<IBookingTravelerRepository["findAll"]>(),
    findAllForTrip: vi.fn<IBookingTravelerRepository["findAllForTrip"]>(),
    findById: vi.fn<IBookingTravelerRepository["findById"]>(),
    findByTraveler: vi
      .fn<IBookingTravelerRepository["findByTraveler"]>()
      .mockResolvedValue(found),
    syncForBooking: vi.fn<IBookingTravelerRepository["syncForBooking"]>(),
    update: vi.fn<IBookingTravelerRepository["update"]>(),
  };
  const unitOfWork = {
    execute: <T>(
      _auth: RequestAuth,
      op: (tx: RlsTransactionClient) => Promise<T>,
    ) => op({} as RlsTransactionClient),
  };

  return {
    repository,
    service: new BookingTravelerService(
      repository,
      unitOfWork as unknown as RlsUnitOfWork,
    ),
  };
}

const auth = {} as RequestAuth;

describe("BookingTravelerService.create", () => {
  it("assigns a traveler who is not assigned yet", async () => {
    const { repository, service } = setup(null);

    await service.create(auth, BOOKING_ID, { travelerId: TRAVELER_ID });

    expect(repository.create).toHaveBeenCalledTimes(1);
  });

  it("returns the existing assignment for an identical request, so a client that still assigns after the booking did cannot fail", async () => {
    const { repository, service } = setup(existing);

    await expect(
      service.create(auth, BOOKING_ID, { travelerId: TRAVELER_ID }),
    ).resolves.toBe(existing);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("treats an omitted seat and an explicit null the same", async () => {
    const { repository, service } = setup(existing);

    await expect(
      service.create(auth, BOOKING_ID, {
        travelerId: TRAVELER_ID,
        seat: null,
        ticketNumber: null,
      }),
    ).resolves.toBe(existing);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it.each([
    ["a seat", { seat: "12A" }],
    ["a ticket number", { ticketNumber: "T-1" }],
  ])(
    "still conflicts, with a code and the field, when it adds %s",
    async (_what, extra) => {
      const { repository, service } = setup(existing);

      const error = await service
        .create(auth, BOOKING_ID, { travelerId: TRAVELER_ID, ...extra })
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: "TRAVELER_ALREADY_ASSIGNED",
        field: "travelerId",
      });
      expect(repository.create).not.toHaveBeenCalled();
    },
  );
});
