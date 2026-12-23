import { describe, expect, it, vi } from "vitest";
import { UnresolvedTimezoneError } from "../domain/errors";
import {
  AmbiguousTimezoneError,
  GeoTzTimezoneResolver,
  type TimezoneResolver,
} from "../reference-data/geo/timezone/timezone-resolver";
import type { Place } from "../generated/prisma/client";
import type { ILocationRepository } from "../repositories/interfaces/ILocationRepository";
import type { RlsTransactionClient } from "../repositories/types";
import { LocationService } from "./location.service";

const transaction = {} as RlsTransactionClient;

function databasePlace(overrides: Partial<Place> = {}): Place {
  return {
    id: "database-place",
    name: "Narita International Airport",
    city: "Narita",
    country: "JP",
    ianaZone: "Asia/Tokyo",
    iataCode: "NRT",
    lat: 35.76858,
    lng: 140.388714,
    ...overrides,
  } as Place;
}

function setup(resolver?: TimezoneResolver) {
  const repository = {
    findByCoordinates: vi
      .fn<ILocationRepository["findByCoordinates"]>()
      .mockResolvedValue(null),
    findByIataCode: vi.fn<ILocationRepository["findByIataCode"]>(),
    findNearestPlace: vi
      .fn<ILocationRepository["findNearestPlace"]>()
      .mockResolvedValue(null),
  };

  return {
    repository,
    service: new LocationService(
      repository,
      resolver ?? new GeoTzTimezoneResolver(),
    ),
  };
}

describe("LocationService", () => {
  it.each([
    {
      code: "CDG",
      name: "Charles de Gaulle International Airport",
      city: "Paris (Roissy-en-France, Val-d'Oise)",
      country: "FR",
      ianaZone: "Europe/Paris",
    },
    {
      code: "HEL",
      name: "Helsinki Vantaa Airport",
      city: "Helsinki (Vantaa)",
      country: "FI",
      ianaZone: "Europe/Helsinki",
    },
    {
      code: "NRT",
      name: "Narita International Airport",
      city: "Narita",
      country: "JP",
      ianaZone: "Asia/Tokyo",
    },
  ])("prefers the canonical database place for $code", async (airport) => {
    const { repository, service } = setup();
    repository.findByIataCode.mockResolvedValue(
      databasePlace({
        id: `database-${airport.code}`,
        name: airport.name,
        city: airport.city,
        country: airport.country,
        ianaZone: airport.ianaZone,
        iataCode: airport.code,
      }),
    );

    await expect(
      service.resolve(transaction, {
        source: "iata",
        iataCode: airport.code,
      }),
    ).resolves.toEqual({
      city: airport.city,
      coordinates: { latitude: 35.76858, longitude: 140.388714 },
      country: airport.country,
      ianaZone: airport.ianaZone,
      iataCode: airport.code,
      name: airport.name,
      placeId: `database-${airport.code}`,
    });
    expect(repository.findByIataCode).toHaveBeenCalledExactlyOnceWith(
      transaction,
      airport.code,
    );
    expect(repository.findByCoordinates).not.toHaveBeenCalled();
  });

  it("fails explicitly on a repository miss, even for a formerly static airport", async () => {
    const { repository, service } = setup();
    repository.findByIataCode.mockResolvedValue(null);

    await expect(
      service.resolve(transaction, { source: "iata", iataCode: "NRT" }),
    ).rejects.toThrow(
      new UnresolvedTimezoneError(
        "No authoritative IANA zone exists for IATA code NRT",
        "IATA_CODE_UNKNOWN",
      ),
    );
    expect(repository.findByIataCode).toHaveBeenCalledExactlyOnceWith(
      transaction,
      "NRT",
    );
    expect(repository.findByCoordinates).not.toHaveBeenCalled();
  });

  it("propagates a database failure", async () => {
    const { repository, service } = setup();
    const failure = new Error("database unavailable");
    repository.findByIataCode.mockRejectedValue(failure);

    await expect(
      service.resolve(transaction, { source: "iata", iataCode: "NRT" }),
    ).rejects.toBe(failure);
  });

  it("rejects an unknown IATA code when the database has no match", async () => {
    const { repository, service } = setup();
    repository.findByIataCode.mockResolvedValue(null);

    await expect(
      service.resolve(transaction, { source: "iata", iataCode: "ZZZ" }),
    ).rejects.toThrow(
      new UnresolvedTimezoneError(
        "No authoritative IANA zone exists for IATA code ZZZ",
        "IATA_CODE_UNKNOWN",
      ),
    );
  });

  it("rejects an incomplete database place", async () => {
    const { repository, service } = setup();
    repository.findByIataCode.mockResolvedValue(databasePlace({ city: null }));

    await expect(
      service.resolve(transaction, { source: "iata", iataCode: "NRT" }),
    ).rejects.toBeInstanceOf(UnresolvedTimezoneError);
  });

  it("rejects an invalid stored IANA zone", async () => {
    const { repository, service } = setup();
    repository.findByIataCode.mockResolvedValue(
      databasePlace({ ianaZone: "Not/A_Real_Zone" }),
    );

    await expect(
      service.resolve(transaction, { source: "iata", iataCode: "NRT" }),
    ).rejects.toBeInstanceOf(UnresolvedTimezoneError);
  });

  it("resolves coordinates through the repository without an airport fallback", async () => {
    const { repository, service } = setup();
    repository.findByCoordinates.mockResolvedValue(databasePlace());

    await expect(
      service.resolve(transaction, {
        source: "coordinates",
        latitude: 35.76858,
        longitude: 140.388714,
      }),
    ).resolves.toEqual({
      city: "Narita",
      coordinates: { latitude: 35.76858, longitude: 140.388714 },
      country: "JP",
      ianaZone: "Asia/Tokyo",
      iataCode: "NRT",
      name: "Narita International Airport",
      placeId: "database-place",
    });
    expect(repository.findByCoordinates).toHaveBeenCalledExactlyOnceWith(
      transaction,
      35.76858,
      140.388714,
    );
    expect(repository.findByIataCode).not.toHaveBeenCalled();
  });

  describe("coordinates", () => {
    const resolveAt = (
      service: LocationService,
      latitude: number,
      longitude: number,
    ) =>
      service.resolve(transaction, {
        source: "coordinates",
        latitude,
        longitude,
      });

    it.each([
      ["Paris", 48.8566, 2.3522, "Europe/Paris"],
      ["Tokyo", 35.6762, 139.6503, "Asia/Tokyo"],
      ["Nuuk", 64.1814, -51.6941, "America/Nuuk"],
      ["Sydney", -33.8688, 151.2093, "Australia/Sydney"],
    ])(
      "resolves the zone of %s offline, with no place id and no place created",
      async (_name, latitude, longitude, ianaZone) => {
        const { repository, service } = setup();

        await expect(resolveAt(service, latitude, longitude)).resolves.toEqual({
          city: null,
          coordinates: { latitude, longitude },
          country: null,
          ianaZone,
          iataCode: null,
          name: `${String(latitude)}, ${String(longitude)}`,
          placeId: null,
        });
        expect(repository.findByIataCode).not.toHaveBeenCalled();
      },
    );

    it("borrows the city and country of the nearest known place within 50 km", async () => {
      const { repository, service } = setup();
      repository.findNearestPlace.mockResolvedValue(
        databasePlace({
          city: "Paris",
          country: "FR",
          ianaZone: "Europe/Paris",
        }),
      );

      const location = await resolveAt(service, 48.8566, 2.3522);

      expect(location).toMatchObject({
        city: "Paris",
        country: "FR",
        ianaZone: "Europe/Paris",
        placeId: null,
        iataCode: null,
      });
      expect(repository.findNearestPlace).toHaveBeenCalledExactlyOnceWith(
        transaction,
        48.8566,
        2.3522,
        50,
      );
    });

    it("takes the zone from the coordinates, never from the nearby place", async () => {
      const { repository, service } = setup();
      repository.findNearestPlace.mockResolvedValue(
        databasePlace({ ianaZone: "Asia/Tokyo" }),
      );

      await expect(resolveAt(service, 48.8566, 2.3522)).resolves.toMatchObject({
        ianaZone: "Europe/Paris",
      });
    });

    it("still uses a place stored with exactly those coordinates, zone and place id included", async () => {
      const { repository, service } = setup();
      repository.findByCoordinates.mockResolvedValue(databasePlace());

      await expect(
        resolveAt(service, 35.76858, 140.388714),
      ).resolves.toMatchObject({
        placeId: "database-place",
        ianaZone: "Asia/Tokyo",
      });
      expect(repository.findNearestPlace).not.toHaveBeenCalled();
    });

    it.each([
      ["the Gulf of Guinea", 0, 0],
      ["the mid-Atlantic", 0, -30],
      ["the South Pacific", -30, -140],
    ])(
      "refuses open water (%s): only an offset zone exists there",
      async (_name, latitude, longitude) => {
        const { repository, service } = setup();
        const failure = await resolveAt(service, latitude, longitude).catch(
          (error: unknown) => error,
        );

        expect(failure).toBeInstanceOf(UnresolvedTimezoneError);
        expect(failure).toMatchObject({
          code: "COORDINATES_NO_ZONE",
          message: "No authoritative IANA zone exists for these coordinates",
        });
        expect(repository.findNearestPlace).not.toHaveBeenCalled();
      },
    );

    it("refuses coordinates that fall in several zones, picking none", async () => {
      const { service } = setup({
        resolve: () => {
          throw new AmbiguousTimezoneError(1, 2, [
            "Europe/Paris",
            "Europe/Rome",
          ]);
        },
      });

      await expect(resolveAt(service, 1, 2)).rejects.toMatchObject({
        code: "COORDINATES_AMBIGUOUS_ZONE",
      });
    });

    it("refuses coordinates the resolver cannot place, never defaulting to UTC", async () => {
      const { service } = setup(new GeoTzTimezoneResolver(() => []));

      await expect(resolveAt(service, 10, 10)).rejects.toMatchObject({
        code: "COORDINATES_NO_ZONE",
      });
    });

    it("lets an unexpected resolver failure through instead of hiding it", async () => {
      const { service } = setup({
        resolve: () => {
          throw new TypeError("boom");
        },
      });

      await expect(resolveAt(service, 1, 2)).rejects.toBeInstanceOf(TypeError);
    });
  });

  it("gives an unknown airport code a stable code", async () => {
    const { repository, service } = setup();
    repository.findByIataCode.mockResolvedValue(null);

    await expect(
      service.resolve(transaction, { source: "iata", iataCode: "ZZZ" }),
    ).rejects.toMatchObject({ code: "IATA_CODE_UNKNOWN" });
  });

  describe("naming the input at fault", () => {
    it("puts an unknown airport code on the locator's iataCode", async () => {
      const { repository, service } = setup();
      repository.findByIataCode.mockResolvedValue(null);

      await expect(
        service.resolve(
          transaction,
          { source: "iata", iataCode: "ZZZ" },
          "schedule.start.location",
        ),
      ).rejects.toMatchObject({
        code: "IATA_CODE_UNKNOWN",
        field: "schedule.start.location.iataCode",
      });
    });

    it("puts an unplaceable point on the locator itself", async () => {
      const { service } = setup();

      await expect(
        service.resolve(
          transaction,
          { source: "coordinates", latitude: 0, longitude: -30 },
          "destination",
        ),
      ).rejects.toMatchObject({
        code: "COORDINATES_NO_ZONE",
        field: "destination",
      });
    });

    it("names no field when the caller does not say where the locator sits", async () => {
      const { repository, service } = setup();
      repository.findByIataCode.mockResolvedValue(null);

      await expect(
        service.resolve(transaction, { source: "iata", iataCode: "ZZZ" }),
      ).rejects.toMatchObject({ field: undefined });
    });
  });
});
