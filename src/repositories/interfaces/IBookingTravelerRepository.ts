import type { BookingTraveler } from "../../generated/prisma/client";
import type { RlsTransactionClient } from "../types";

export interface BookingTravelerPersistenceInput {
  bookingId: string;
  seat: string | null;
  ticketNumber: string | null;
  travelerId: string;
}

export interface NormalizedBookingTraveler {
  seat: string | null;
  /**
   * `undefined` leaves an existing assignment's ticket number as it is (a
   * flight's legs know seats only); a string or null sets it.
   */
  ticketNumber?: string | null;
  travelerId: string;
}

export type BookingTravelerUpdatePersistenceInput = Partial<
  Pick<BookingTravelerPersistenceInput, "seat" | "ticketNumber">
>;

export interface IBookingTravelerRepository {
  create(
    transaction: RlsTransactionClient,
    input: BookingTravelerPersistenceInput,
  ): Promise<BookingTraveler>;

  findAll(
    transaction: RlsTransactionClient,
    bookingId: string,
  ): Promise<BookingTraveler[]>;

  /**
   * Returns the traveler assignments of every booking of one trip in a
   * single query, so callers never loop over bookings.
   */
  findAllForTrip(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<BookingTraveler[]>;

  findById(
    transaction: RlsTransactionClient,
    bookingId: string,
    bookingTravelerId: string,
  ): Promise<BookingTraveler | null>;

  findByTraveler(
    transaction: RlsTransactionClient,
    bookingId: string,
    travelerId: string,
  ): Promise<BookingTraveler | null>;

  update(
    transaction: RlsTransactionClient,
    bookingId: string,
    bookingTravelerId: string,
    input: BookingTravelerUpdatePersistenceInput,
  ): Promise<BookingTraveler | null>;

  delete(
    transaction: RlsTransactionClient,
    bookingId: string,
    bookingTravelerId: string,
  ): Promise<boolean>;

  syncForBooking(
    transaction: RlsTransactionClient,
    bookingId: string,
    travelers: NormalizedBookingTraveler[],
  ): Promise<void>;
}
