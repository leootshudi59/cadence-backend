import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import {
  TravelerRequiredError,
  UnresolvedTimezoneError,
} from "../domain/errors";
import { dateOnlyToStoredDate } from "../domain/time";
import type { CreateTripBody } from "../dtos/trip";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import type {
  ITripRepository,
  TripRecord,
} from "../repositories/interfaces/ITripRepository";
import type { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import type { LocationService } from "./location.service";
import { TripService } from "./trip.service";

const ACCOUNT_ID = "10000000-0000-4000-8000-000000000001";
const TRAVELER_ID = "20000000-0000-4000-8000-000000000001";
const TRIP_ID = "30000000-0000-4000-8000-000000000001";

function authWith(travelerProfileId: string | null): RequestAuth {
  return {
    accountId: ACCOUNT_ID,
    claims: {
      aud: "authenticated",
      exp: 4_102_444_800,
      iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
      role: "authenticated",
      sub: ACCOUNT_ID,
    },
    travelerProfileId,
    userId: ACCOUNT_ID,
  };
}

const input = {
  title: "Tokyo",
  destination: { source: "iata", iataCode: "NRT" },
  startDate: "2027-06-01",
  endDate: "2027-06-08",
  status: "planned",
  budgetAmount: null,
  budgetCurrency: null,
  baseCurrency: "EUR",
} as CreateTripBody;

function tripRecord(overrides: Partial<TripRecord> = {}): TripRecord {
  return {
    id: TRIP_ID,
    ownerId: ACCOUNT_ID,
    title: "Tokyo",
    destinationCity: "Narita",
    destinationCountry: "JP",
    placeId: "40000000-0000-4000-8000-000000000001",
    ianaZone: "Asia/Tokyo",
    startDate: dateOnlyToStoredDate("2027-06-01"),
    endDate: dateOnlyToStoredDate("2027-06-08"),
    budgetAmount: null,
    budgetCurrency: null,
    participants: [],
    place: { category: "AIRPORT", iataCode: "NRT" },
    ...overrides,
  } as TripRecord;
}

function setup() {
  const transaction = {
    id: "the-one-transaction",
  } as unknown as RlsTransactionClient;
  const execute = vi.fn(
    <T>(
      _auth: RequestAuth,
      operation: (tx: RlsTransactionClient) => Promise<T>,
    ) => operation(transaction),
  );
  const tripRepository = {
    create: vi.fn<ITripRepository["create"]>().mockResolvedValue(tripRecord()),
    delete: vi.fn<ITripRepository["delete"]>(),
    findAll: vi.fn<ITripRepository["findAll"]>(),
    findById: vi
      .fn<ITripRepository["findById"]>()
      .mockResolvedValue(tripRecord()),
    findParticipantDisplayNames: vi
      .fn<ITripRepository["findParticipantDisplayNames"]>()
      .mockResolvedValue(new Map()),
    findRowById: vi.fn<ITripRepository["findRowById"]>(),
    update: vi.fn<ITripRepository["update"]>(),
  };
  const participantRepository = {
    create: vi.fn<IParticipantRepository["create"]>(),
    delete: vi.fn<IParticipantRepository["delete"]>(),
    findAll: vi.fn<IParticipantRepository["findAll"]>(),
    findById: vi.fn<IParticipantRepository["findById"]>(),
    findByTraveler: vi.fn<IParticipantRepository["findByTraveler"]>(),
    update: vi.fn<IParticipantRepository["update"]>(),
  };
  const locationService = {
    resolve: vi.fn().mockResolvedValue({
      city: "Narita",
      country: "JP",
      ianaZone: "Asia/Tokyo",
      iataCode: "NRT",
      name: "Narita",
      placeId: "40000000-0000-4000-8000-000000000001",
    }),
  };
  const service = new TripService(
    tripRepository,
    participantRepository,
    locationService as unknown as LocationService,
    { execute } as unknown as RlsUnitOfWork,
  );

  return {
    execute,
    locationService,
    participantRepository,
    service,
    transaction,
    tripRepository,
  };
}

describe("TripService.create", () => {
  it("creates the trip and the caller's owner participant in the same transaction", async () => {
    const { participantRepository, service, transaction, tripRepository } =
      setup();

    await service.create(authWith(TRAVELER_ID), input);

    expect(tripRepository.create.mock.calls[0]?.[0]).toBe(transaction);
    expect(participantRepository.create).toHaveBeenCalledTimes(1);
    const [participantTransaction, participant] =
      participantRepository.create.mock.calls[0] ?? [];
    expect(participantTransaction).toBe(transaction);
    expect(participant).toMatchObject({
      tripId: TRIP_ID,
      travelerId: TRAVELER_ID,
      role: "owner",
      inviteStatus: "accepted",
    });
    expect(participant?.respondedAt).not.toBeNull();
  });

  it("opens exactly one transaction for the whole creation", async () => {
    const { execute, service } = setup();

    await service.create(authWith(TRAVELER_ID), input);

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("returns the trip re-read with its participants", async () => {
    const { service, tripRepository } = setup();
    const withOwner = tripRecord({
      participants: [
        { id: "p1", travelerId: TRAVELER_ID },
      ] as TripRecord["participants"],
    });
    tripRepository.findById.mockResolvedValue(withOwner);

    const { trip } = await service.create(authWith(TRAVELER_ID), input);

    expect(trip).toBe(withOwner);
  });

  it("refuses an account with no traveler, before opening a transaction or writing anything", () => {
    const { execute, participantRepository, service, tripRepository } = setup();

    expect(() => service.create(authWith(null), input)).toThrow(
      TravelerRequiredError,
    );
    expect(execute).not.toHaveBeenCalled();
    expect(tripRepository.create).not.toHaveBeenCalled();
    expect(participantRepository.create).not.toHaveBeenCalled();
  });

  it("gives the no-traveler refusal a stable code", () => {
    const { service } = setup();
    let caught: unknown;

    try {
      void service.create(authWith(null), input);
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({ code: "TRAVELER_REQUIRED" });
  });

  it("lets a failing owner step fail the whole call, so the transaction rolls the trip back", async () => {
    const { participantRepository, service } = setup();
    participantRepository.create.mockRejectedValue(
      new Error("owner step failed"),
    );

    await expect(service.create(authWith(TRAVELER_ID), input)).rejects.toThrow(
      "owner step failed",
    );
  });

  it("creates nothing when the destination cannot be placed", async () => {
    const { locationService, participantRepository, service, tripRepository } =
      setup();
    locationService.resolve.mockRejectedValue(
      new UnresolvedTimezoneError("no zone", "COORDINATES_NO_ZONE"),
    );

    await expect(
      service.create(authWith(TRAVELER_ID), input),
    ).rejects.toMatchObject({
      code: "COORDINATES_NO_ZONE",
    });
    expect(tripRepository.create).not.toHaveBeenCalled();
    expect(participantRepository.create).not.toHaveBeenCalled();
  });

  it("refuses coordinates with no known place nearby, with a stable code, before writing", async () => {
    const { locationService, tripRepository, service } = setup();
    locationService.resolve.mockResolvedValue({
      city: null,
      country: null,
      ianaZone: "Europe/Paris",
      iataCode: null,
      name: "x",
      placeId: null,
    });

    await expect(
      service.create(authWith(TRAVELER_ID), input),
    ).rejects.toMatchObject({
      code: "DESTINATION_NO_NEARBY_PLACE",
    });
    expect(tripRepository.create).not.toHaveBeenCalled();
  });

  it("stores the zone, city, country and place of the resolved destination", async () => {
    const { service, tripRepository } = setup();

    await service.create(authWith(TRAVELER_ID), input);

    expect(tripRepository.create.mock.calls[0]?.[1]).toMatchObject({
      destinationCity: "Narita",
      destinationCountry: "JP",
      ianaZone: "Asia/Tokyo",
      placeId: "40000000-0000-4000-8000-000000000001",
    });
  });
});

describe("TripService reads and updates", () => {
  it("lists trips with ONE trip read however many there are", async () => {
    const { service, tripRepository } = setup();
    tripRepository.findAll.mockResolvedValue([
      tripRecord(),
      tripRecord({ id: "x" }),
      tripRecord({ id: "y" }),
    ]);

    const details = await service.findAll(authWith(TRAVELER_ID));

    expect(details).toHaveLength(3);
    expect(tripRepository.findAll).toHaveBeenCalledTimes(1);
    expect(tripRepository.findById).not.toHaveBeenCalled();
  });

  it("reads every participant's display name in ONE call for all the trips", async () => {
    const { service, tripRepository } = setup();
    tripRepository.findAll.mockResolvedValue([
      tripRecord(),
      tripRecord({ id: "x" }),
      tripRecord({ id: "y" }),
    ]);
    tripRepository.findParticipantDisplayNames.mockResolvedValue(
      new Map([["p1", "Ada Lovelace"]]),
    );

    const details = await service.findAll(authWith(TRAVELER_ID));

    expect(tripRepository.findParticipantDisplayNames).toHaveBeenCalledTimes(1);
    expect(
      tripRepository.findParticipantDisplayNames.mock.calls[0]?.[1],
    ).toEqual([TRIP_ID, "x", "y"]);
    expect(details[0]?.participantNames.get("p1")).toBe("Ada Lovelace");
  });

  it("changes the destination with the same resolution rules", async () => {
    const { locationService, service, tripRepository } = setup();
    tripRepository.update.mockResolvedValue(tripRecord());

    await service.update(authWith(TRAVELER_ID), TRIP_ID, {
      destination: { source: "coordinates", latitude: 48.85, longitude: 2.35 },
    });

    expect(locationService.resolve).toHaveBeenCalledWith(
      expect.anything(),
      { source: "coordinates", latitude: 48.85, longitude: 2.35 },
      "destination",
    );
    expect(tripRepository.update.mock.calls[0]?.[2]).toMatchObject({
      ianaZone: "Asia/Tokyo",
    });
  });

  it("refuses a destination update that cannot be placed, writing nothing", async () => {
    const { locationService, service, tripRepository } = setup();
    locationService.resolve.mockRejectedValue(
      new UnresolvedTimezoneError("x", "COORDINATES_NO_ZONE"),
    );

    await expect(
      service.update(authWith(TRAVELER_ID), TRIP_ID, {
        destination: { source: "coordinates", latitude: 0, longitude: 0 },
      }),
    ).rejects.toMatchObject({ code: "COORDINATES_NO_ZONE" });
    expect(tripRepository.update).not.toHaveBeenCalled();
  });
});
