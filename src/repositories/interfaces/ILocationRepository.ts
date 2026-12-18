import type { Place } from "../../generated/prisma/client";
import type { RlsTransactionClient } from "../types";

export interface ILocationRepository {
  findByCoordinates(
    transaction: RlsTransactionClient,
    latitude: number,
    longitude: number,
  ): Promise<Place | null>;

  /**
   * The existing place (with a city and a country) nearest to a point and no
   * farther than `radiusKm`, or null. Read-only: a place is never created from
   * a user's coordinates.
   */
  findNearestPlace(
    transaction: RlsTransactionClient,
    latitude: number,
    longitude: number,
    radiusKm: number,
  ): Promise<Place | null>;

  findByIataCode(
    transaction: RlsTransactionClient,
    iataCode: string,
  ): Promise<Place | null>;
}
