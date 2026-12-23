import { Inject, Injectable } from "@nestjs/common";
import { LOCATION_REPOSITORY } from "../constants/repository-tokens.constants";
import {
  NEAREST_PLACE_RADIUS_KM,
  TIMEZONE_RESOLVER,
} from "../constants/timezone.constants";
import { InvalidInputError, UnresolvedTimezoneError } from "../domain/errors";
import { assertIanaZone } from "../domain/time";
import type { LocationLocator } from "../dtos/location";
import type { Place } from "../generated/prisma/client";
import type { ILocationRepository } from "../repositories/interfaces/ILocationRepository";
import type { RlsTransactionClient } from "../repositories/types";
import {
  AmbiguousTimezoneError,
  InvalidCoordinatesError,
  TimezoneResolutionError,
  type TimezoneResolver,
} from "../reference-data/geo/timezone/timezone-resolver";

/**
 * A resolved location. `city` and `country` are null only for a coordinates
 * destination with no known place nearby: the zone is then the whole answer.
 */
export interface ResolvedLocation {
  city: string | null;
  /**
   * Where the location is, when known: the place's own coordinates, or the
   * coordinates the caller gave. Never estimated.
   */
  coordinates: { latitude: number; longitude: number };
  country: string | null;
  ianaZone: string;
  iataCode: string | null;
  name: string;
  placeId: string | null;
}

/** An airport: always a canonical place, so always a city and a country. */
export interface ResolvedAirportLocation extends ResolvedLocation {
  city: string;
  country: string;
  placeId: string;
}

/**
 * Converts a Prisma Place into the location representation used by
 * application services.
 *
 * A resolved location must have a city, country and valid IANA timezone.
 * Database places missing one of these authoritative values cannot be used.
 *
 * @param place Prisma Place returned by the location repository.
 * @returns The validated application-level resolved location.
 * @throws UnresolvedTimezoneError When required geographic data is missing
 * or the stored IANA timezone is invalid.
 */
function toResolvedLocation(place: Place): ResolvedAirportLocation {
  if (place.city === null || place.country === null) {
    throw new UnresolvedTimezoneError(
      "The resolved place is missing a city or country",
      "LOCATION_UNUSABLE",
    );
  }

  try {
    assertIanaZone(place.ianaZone);
  } catch {
    throw new UnresolvedTimezoneError(
      "The resolved place has an invalid IANA zone",
      "LOCATION_UNUSABLE",
    );
  }

  return {
    city: place.city,
    coordinates: {
      latitude: Number(place.lat),
      longitude: Number(place.lng),
    },
    country: place.country,
    ianaZone: place.ianaZone,
    iataCode: place.iataCode,
    name: place.name,
    placeId: place.id,
  };
}

@Injectable()
export class LocationService {
  constructor(
    @Inject(LOCATION_REPOSITORY)
    private readonly locationRepository: ILocationRepository,
    @Inject(TIMEZONE_RESOLVER)
    private readonly timezoneResolver: TimezoneResolver,
  ) {}

  /**
   * Resolves a location from coordinates or an IATA airport code.
   *
   * An airport resolves only from a canonical Place row (PostgreSQL is the only
   * source), which also provides its Place id.
   *
   * Coordinates resolve to their IANA zone at runtime, offline, for ANY valid
   * point: exactly one zone is used; none (open water, which only has an
   * offset zone), several or an unusable one is an error. A place is NEVER
   * created from coordinates and there is never a UTC default or a guess.
   * When a place stored with exactly those coordinates exists it is used as
   * is; otherwise the trip keeps no place id and borrows a city and country
   * from the nearest known place within {@link NEAREST_PLACE_RADIUS_KM}, or
   * has none.
   *
   * @param transaction Current authenticated RLS transaction.
   * @param locator Coordinates or IATA code identifying the location.
   * @param field Where the locator sits in the request body: a failure then
   * names the input at fault (`<field>.iataCode` for an airport code).
   * @returns A validated resolved location.
   * @throws UnresolvedTimezoneError When no authoritative timezone can
   * be resolved for the supplied locator (stable `code` on the error).
   */
  resolve(
    transaction: RlsTransactionClient,
    locator: Extract<LocationLocator, { source: "iata" }>,
    field?: string,
  ): Promise<ResolvedAirportLocation>;
  resolve(
    transaction: RlsTransactionClient,
    locator: LocationLocator,
    field?: string,
  ): Promise<ResolvedLocation>;
  async resolve(
    transaction: RlsTransactionClient,
    locator: LocationLocator,
    field?: string,
  ): Promise<ResolvedLocation> {
    try {
      return await this.resolveLocator(transaction, locator);
    } catch (error) {
      if (field !== undefined && error instanceof InvalidInputError) {
        error.at(locator.source === "iata" ? `${field}.iataCode` : field);
      }

      throw error;
    }
  }

  private async resolveLocator(
    transaction: RlsTransactionClient,
    locator: LocationLocator,
  ): Promise<ResolvedLocation> {
    if (locator.source === "coordinates") {
      return this.resolveCoordinates(
        transaction,
        locator.latitude,
        locator.longitude,
      );
    }

    const place = await this.locationRepository.findByIataCode(
      transaction,
      locator.iataCode,
    );

    if (place === null) {
      throw new UnresolvedTimezoneError(
        `No authoritative IANA zone exists for IATA code ${locator.iataCode}`,
        "IATA_CODE_UNKNOWN",
      );
    }

    return toResolvedLocation(place);
  }

  private async resolveCoordinates(
    transaction: RlsTransactionClient,
    latitude: number,
    longitude: number,
  ): Promise<ResolvedLocation> {
    const exact = await this.locationRepository.findByCoordinates(
      transaction,
      latitude,
      longitude,
    );

    if (exact !== null) {
      return toResolvedLocation(exact);
    }

    const ianaZone = this.zoneOf(latitude, longitude);
    const nearest = await this.locationRepository.findNearestPlace(
      transaction,
      latitude,
      longitude,
      NEAREST_PLACE_RADIUS_KM,
    );

    return {
      city: nearest?.city ?? null,
      coordinates: { latitude, longitude },
      country: nearest?.country ?? null,
      ianaZone,
      iataCode: null,
      name: `${String(latitude)}, ${String(longitude)}`,
      placeId: null,
    };
  }

  /** The one IANA zone of a point, or a stable error: never UTC, never a pick. */
  private zoneOf(latitude: number, longitude: number): string {
    let zone: string;

    try {
      zone = this.timezoneResolver.resolve(latitude, longitude);
    } catch (error) {
      if (error instanceof AmbiguousTimezoneError) {
        throw new UnresolvedTimezoneError(
          "Several IANA zones exist for these coordinates",
          "COORDINATES_AMBIGUOUS_ZONE",
        );
      }

      if (
        error instanceof TimezoneResolutionError ||
        error instanceof InvalidCoordinatesError
      ) {
        throw new UnresolvedTimezoneError(
          "No authoritative IANA zone exists for these coordinates",
          "COORDINATES_NO_ZONE",
        );
      }

      throw error;
    }

    // Open water only has the fixed-offset "Etc/GMT±N" zones: a mathematical
    // offset, not the civil time of any place.
    if (zone.startsWith("Etc/")) {
      throw new UnresolvedTimezoneError(
        "No authoritative IANA zone exists for these coordinates",
        "COORDINATES_NO_ZONE",
      );
    }

    return zone;
  }
}
