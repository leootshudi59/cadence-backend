import { Injectable } from "@nestjs/common";
import { greatCircleKm } from "../../domain/geo/great-circle";
import type { Place } from "../../generated/prisma/client";
import type { ILocationRepository } from "../interfaces/ILocationRepository";
import type { RlsTransactionClient } from "../types";

@Injectable()
export class PrismaLocationRepository implements ILocationRepository {
  findByCoordinates(
    transaction: RlsTransactionClient,
    latitude: number,
    longitude: number,
  ): Promise<Place | null> {
    return transaction.place.findFirst({
      where: {
        lat: latitude,
        lng: longitude,
      },
      orderBy: {
        updatedAt: "desc",
      },
    });
  }

  async findNearestPlace(
    transaction: RlsTransactionClient,
    latitude: number,
    longitude: number,
    radiusKm: number,
  ): Promise<Place | null> {
    // A latitude/longitude box that contains the circle narrows the scan; the
    // exact distance is then measured on the few rows inside it.
    const latDelta = radiusKm / 111;
    const lngDelta =
      Math.abs(latitude) >= 85
        ? 180
        : radiusKm / (111 * Math.cos((latitude * Math.PI) / 180));
    const west = longitude - lngDelta;
    const east = longitude + lngDelta;
    const longitudeRanges =
      west < -180
        ? [{ gte: west + 360 }, { lte: east }]
        : east > 180
          ? [{ gte: west }, { lte: east - 360 }]
          : [{ gte: west, lte: east }];

    const candidates = await transaction.place.findMany({
      where: {
        city: { not: null },
        country: { not: null },
        lat: { gte: latitude - latDelta, lte: latitude + latDelta },
        OR: longitudeRanges.map((range) => ({ lng: range })),
      },
    });

    let nearest: Place | null = null;
    let nearestKm = radiusKm;

    for (const candidate of candidates) {
      const distanceKm = greatCircleKm(
        latitude,
        longitude,
        Number(candidate.lat),
        Number(candidate.lng),
      );

      if (distanceKm <= nearestKm) {
        nearest = candidate;
        nearestKm = distanceKm;
      }
    }

    return nearest;
  }

  findByIataCode(
    transaction: RlsTransactionClient,
    iataCode: string,
  ): Promise<Place | null> {
    return transaction.place.findFirst({
      where: {
        category: "AIRPORT",
        iataCode,
      },
      orderBy: {
        updatedAt: "desc",
      },
    });
  }
}
