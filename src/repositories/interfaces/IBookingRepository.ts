import type { BookingDetailsStored } from "../../dtos/booking";
import type { StoredDate } from "../../domain/time";
import type { Booking, Place } from "../../generated/prisma/client";
import type {
  BookingDetailType,
  BookingStatusValue,
  RlsTransactionClient,
  VerificationStatusValue,
} from "../types";

/**
 * A booking as the API shows it: the row plus the coordinates of the places it
 * starts and ends at, so the response can say where it is.
 */
export interface BookingRecord extends Booking {
  endPlace: Pick<Place, "lat" | "lng"> | null;
  startPlace: Pick<Place, "lat" | "lng"> | null;
}

export interface BookingPersistenceInput {
  confirmationNumber: string | null;
  details: BookingDetailsStored;
  endAt: StoredDate | null;
  endIanaZone: string | null;
  endPlaceId: string | null;
  extractionConfidence: number | null;
  providerName: string | null;
  rawIngestionId: string | null;
  startAt: StoredDate;
  startIanaZone: string;
  startPlaceId: string | null;
  status: BookingStatusValue;
  title: string;
  tripId: string;
  type: BookingDetailType;
  verificationStatus: VerificationStatusValue;
}

export type BookingUpdatePersistenceInput = Partial<
  Omit<BookingPersistenceInput, "tripId">
>;

export interface IBookingRepository {
  create(
    transaction: RlsTransactionClient,
    input: BookingPersistenceInput,
  ): Promise<BookingRecord>;

  findAll(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<BookingRecord[]>;

  /**
   * The trip's booking rows alone, with no places: what the rules engine's
   * context needs, so evaluation keeps its fixed number of reads.
   */
  findRowsForTrip(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<Booking[]>;

  findById(
    transaction: RlsTransactionClient,
    tripId: string,
    bookingId: string,
  ): Promise<BookingRecord | null>;

  update(
    transaction: RlsTransactionClient,
    tripId: string,
    bookingId: string,
    input: BookingUpdatePersistenceInput,
  ): Promise<BookingRecord | null>;

  delete(
    transaction: RlsTransactionClient,
    tripId: string,
    bookingId: string,
  ): Promise<boolean>;
}
