import { Inject, Injectable } from "@nestjs/common";
import {
  BOOKING_REPOSITORY,
  BOOKING_TRAVELER_REPOSITORY,
  PARTICIPANT_REPOSITORY,
  TRIP_REPOSITORY,
} from "../constants/repository-tokens.constants";
import type { TripContext } from "../domain/engine/context";
import { NotFoundError } from "../domain/errors";
import type { Instant } from "../domain/time";
import { toTripContext } from "../mappers/trip-evaluation-context.mapper";
import type { IBookingRepository } from "../repositories/interfaces/IBookingRepository";
import type { IBookingTravelerRepository } from "../repositories/interfaces/IBookingTravelerRepository";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import type { ITripRepository } from "../repositories/interfaces/ITripRepository";
import type { RlsTransactionClient } from "../repositories/types";

/**
 * Loads everything the rules engine needs to evaluate one trip.
 *
 * It runs inside a transaction the caller already opened through
 * `RlsUnitOfWork`, so every read goes through the caller's RLS identity and
 * the whole context is a consistent snapshot. The reads are fixed — one each
 * for the trip, its participants, its bookings and its booking-traveler
 * assignments — however many bookings the trip has. No rule ever queries.
 */
@Injectable()
export class TripEvaluationContextLoader {
  constructor(
    @Inject(TRIP_REPOSITORY)
    private readonly tripRepository: ITripRepository,
    @Inject(PARTICIPANT_REPOSITORY)
    private readonly participantRepository: IParticipantRepository,
    @Inject(BOOKING_REPOSITORY)
    private readonly bookingRepository: IBookingRepository,
    @Inject(BOOKING_TRAVELER_REPOSITORY)
    private readonly bookingTravelerRepository: IBookingTravelerRepository,
  ) {}

  /**
   * @param transaction The caller's RLS transaction.
   * @param tripId Trip identifier.
   * @param now Current instant, injected by the caller.
   * @returns The trip's evaluation context.
   * @throws NotFoundError When the trip does not exist or is not visible; the
   *   two cases are indistinguishable by design.
   */
  async load(
    transaction: RlsTransactionClient,
    tripId: string,
    now: Instant,
  ): Promise<TripContext> {
    const trip = await this.tripRepository.findRowById(transaction, tripId);

    if (trip === null) {
      throw new NotFoundError("Trip");
    }

    // One interactive transaction runs one statement at a time, so these are
    // awaited in sequence rather than raced.
    const participants = await this.participantRepository.findAll(
      transaction,
      tripId,
    );
    const bookings = await this.bookingRepository.findRowsForTrip(
      transaction,
      tripId,
    );
    const bookingTravelers =
      await this.bookingTravelerRepository.findAllForTrip(transaction, tripId);

    return toTripContext(
      { trip, participants, bookings, bookingTravelers },
      now,
    );
  }
}
