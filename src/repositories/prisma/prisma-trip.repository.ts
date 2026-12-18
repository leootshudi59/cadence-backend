import { Injectable } from "@nestjs/common";
import { TripStatus as PrismaTripStatus } from "../../generated/prisma";
import type { Trip } from "../../generated/prisma/client";
import type {
  ITripRepository,
  TripPersistenceInput,
  TripRecord,
  TripUpdatePersistenceInput,
} from "../interfaces/ITripRepository";
import type { RlsTransactionClient, TripStatusValue } from "../types";
import { rethrowPersistenceError } from "./prisma-errors";

/**
 * Maps the application-level trip status values to the corresponding
 * Prisma enum values expected by PostgreSQL.
 */
const PRISMA_TRIP_STATUS: Record<TripStatusValue, PrismaTripStatus> = {
  draft: PrismaTripStatus.DRAFT,
  planned: PrismaTripStatus.PLANNED,
  ongoing: PrismaTripStatus.ONGOING,
  past: PrismaTripStatus.PAST,
  cancelled: PrismaTripStatus.CANCELLED,
};

/** The destination place's airport columns and the participants, in one include. */
const TRIP_INCLUDE = {
  participants: { orderBy: { invitedAt: "asc" } },
  place: { select: { category: true, iataCode: true } },
} as const;

@Injectable()
export class PrismaTripRepository implements ITripRepository {
  /**
   * Creates a trip and returns it with its (still empty) participants.
   *
   * The application-level trip status is converted to the corresponding
   * Prisma enum before persistence.
   */
  async create(
    transaction: RlsTransactionClient,
    input: TripPersistenceInput,
  ): Promise<TripRecord> {
    try {
      return await transaction.trip.create({
        data: {
          ...input,
          status: PRISMA_TRIP_STATUS[input.status],
        },
        include: TRIP_INCLUDE,
      });
    } catch (error) {
      rethrowPersistenceError(error);
    }
  }

  /**
   * Returns every trip visible through the current RLS transaction,
   * ordered chronologically by start date.
   */
  findAll(transaction: RlsTransactionClient): Promise<TripRecord[]> {
    return transaction.trip.findMany({
      include: TRIP_INCLUDE,
      orderBy: {
        startDate: "asc",
      },
    });
  }

  /**
   * Finds a trip by id through the current RLS transaction.
   *
   * @returns The Prisma Trip when found, otherwise null.
   */
  findById(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<TripRecord | null> {
    return transaction.trip.findUnique({
      where: {
        id: tripId,
      },
      include: TRIP_INCLUDE,
    });
  }

  async findParticipantDisplayNames(
    transaction: RlsTransactionClient,
    tripIds: readonly string[],
  ): Promise<Map<string, string>> {
    const names = new Map<string, string>();

    if (tripIds.length === 0) return names;

    // private.trip_participant_display_names (SECURITY DEFINER) is the only way
    // to read another participant's name: it returns nothing else.
    const rows = await transaction.$queryRaw<
      { display_name: string; participant_id: string }[]
    >`SELECT participant_id, display_name
      FROM private.trip_participant_display_names(${[...tripIds]}::uuid[])`;

    for (const row of rows) {
      names.set(row.participant_id, row.display_name);
    }

    return names;
  }

  /** Finds the trip row alone (no participants, no place). */
  findRowById(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<Trip | null> {
    return transaction.trip.findUnique({ where: { id: tripId } });
  }

  /**
   * Updates the supplied fields of an existing trip.
   *
   * When the trip status is supplied, its application value is converted
   * to the corresponding Prisma enum before persistence.
   *
   * @returns The updated Prisma Trip, or null when no row was updated.
   */
  async update(
    transaction: RlsTransactionClient,
    tripId: string,
    input: TripUpdatePersistenceInput,
  ): Promise<TripRecord | null> {
    const { status, ...rest } = input;

    try {
      const updated = await transaction.trip.updateMany({
        where: {
          id: tripId,
        },
        data: {
          ...rest,
          ...(status === undefined
            ? {}
            : { status: PRISMA_TRIP_STATUS[status] }),
        },
      });

      if (updated.count === 0) {
        return null;
      }

      return transaction.trip.findUnique({
        where: {
          id: tripId,
        },
        include: TRIP_INCLUDE,
      });
    } catch (error) {
      rethrowPersistenceError(error);
    }
  }

  /**
   * Deletes a trip through the current RLS transaction.
   *
   * @returns True when a trip was deleted, otherwise false.
   */
  async delete(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<boolean> {
    const deleted = await transaction.trip.deleteMany({
      where: {
        id: tripId,
      },
    });

    return deleted.count > 0;
  }
}
