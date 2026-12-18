import { describe, expect, it, vi } from "vitest";
import type { RlsTransactionClient } from "../types";
import { PrismaLocationRepository } from "./prisma-location.repository";

describe("PrismaLocationRepository", () => {
  it("queries canonical airport Places by IATA code", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const transaction = {
      place: { findFirst },
    } as unknown as RlsTransactionClient;

    await new PrismaLocationRepository().findByIataCode(transaction, "NRT");

    expect(findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { category: "AIRPORT", iataCode: "NRT" },
      orderBy: { updatedAt: "desc" },
    });
  });

  it("preserves exact coordinate lookup through Places", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const transaction = {
      place: { findFirst },
    } as unknown as RlsTransactionClient;

    await new PrismaLocationRepository().findByCoordinates(
      transaction,
      35.76858,
      140.388714,
    );

    expect(findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { lat: 35.76858, lng: 140.388714 },
      orderBy: { updatedAt: "desc" },
    });
  });

  describe("findNearestPlace", () => {
    const place = (id: string, lat: number, lng: number) => ({
      id,
      lat: { toString: () => String(lat), valueOf: () => lat },
      lng: { toString: () => String(lng), valueOf: () => lng },
    });

    function withCandidates(candidates: unknown[]) {
      const findMany = vi.fn().mockResolvedValue(candidates);
      const transaction = {
        place: { findMany },
      } as unknown as RlsTransactionClient;

      return { findMany, transaction };
    }

    it("returns the closest place by great-circle distance, not the first one found", async () => {
      const { transaction } = withCandidates([
        place("far", 48.95, 2.55), // ~20 km from Paris
        place("near", 48.86, 2.36), // ~1 km
        place("middle", 48.9, 2.4), // ~7 km
      ]);

      const nearest = await new PrismaLocationRepository().findNearestPlace(
        transaction,
        48.8566,
        2.3522,
        50,
      );

      expect(nearest).toMatchObject({ id: "near" });
    });

    it("never returns a place beyond the radius, even when it is the only candidate", async () => {
      const { transaction } = withCandidates([place("lyon", 45.76, 4.84)]);

      await expect(
        new PrismaLocationRepository().findNearestPlace(
          transaction,
          48.8566,
          2.3522,
          50,
        ),
      ).resolves.toBeNull();
    });

    it("only considers places that have a city and a country, inside a box around the point", async () => {
      const { findMany, transaction } = withCandidates([]);

      await new PrismaLocationRepository().findNearestPlace(
        transaction,
        48.8566,
        2.3522,
        50,
      );

      const query = findMany.mock.calls[0]?.[0] as {
        where: Record<string, unknown>;
      };
      expect(query.where).toMatchObject({
        city: { not: null },
        country: { not: null },
      });
      expect(query.where["lat"]).toEqual({
        gte: expect.closeTo(48.8566 - 50 / 111, 6) as number,
        lte: expect.closeTo(48.8566 + 50 / 111, 6) as number,
      });
    });

    it("searches both sides of the antimeridian", async () => {
      const { findMany, transaction } = withCandidates([]);

      await new PrismaLocationRepository().findNearestPlace(
        transaction,
        -17.7,
        179.9,
        50,
      );

      const query = findMany.mock.calls[0]?.[0] as {
        where: { OR: { lng: Record<string, number> }[] };
      };
      expect(query.where.OR).toHaveLength(2);
    });
  });
});
