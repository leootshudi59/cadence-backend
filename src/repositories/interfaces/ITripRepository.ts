import type { StoredDate } from "../../domain/time";
import type {
  Place,
  Trip,
  TripParticipant,
} from "../../generated/prisma/client";
import type { RlsTransactionClient, TripStatusValue } from "../types";

/**
 * A trip as the API shows it: the row, its participants (one fixed read for
 * any number of trips) and the two columns of its destination place that tell
 * whether the destination is an airport and which one.
 */
export interface TripRecord extends Trip {
  participants: TripParticipant[];
  place: Pick<Place, "category" | "iataCode"> | null;
}

export interface TripPersistenceInput {
  baseCurrency: string;
  budgetAmount: string | null;
  budgetCurrency: string | null;
  coverImageUrl: string | null;
  destinationCity: string;
  destinationCountry: string;
  endDate: StoredDate;
  ianaZone: string;
  ownerId: string;
  placeId: string | null;
  startDate: StoredDate;
  status: TripStatusValue;
  title: string;
}

export type TripUpdatePersistenceInput = Partial<
  Omit<TripPersistenceInput, "ownerId">
>;

export interface ITripRepository {
  create(
    transaction: RlsTransactionClient,
    input: TripPersistenceInput,
  ): Promise<TripRecord>;

  findAll(transaction: RlsTransactionClient): Promise<TripRecord[]>;

  findById(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<TripRecord | null>;

  /**
   * Display names ("first last") of the participants of the given trips, as the
   * database lets THIS caller see them: only for trips the caller owns or is an
   * accepted participant of, only accepted participants plus the travelers the
   * caller controls, and never anything else of a traveler. One read for any
   * number of trips. Keyed by participant id.
   */
  findParticipantDisplayNames(
    transaction: RlsTransactionClient,
    tripIds: readonly string[],
  ): Promise<Map<string, string>>;

  /**
   * The trip row alone, without its participants or place: what the rules
   * engine's context needs, so evaluation keeps its fixed number of reads.
   */
  findRowById(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<Trip | null>;

  update(
    transaction: RlsTransactionClient,
    tripId: string,
    input: TripUpdatePersistenceInput,
  ): Promise<TripRecord | null>;

  delete(transaction: RlsTransactionClient, tripId: string): Promise<boolean>;
}
