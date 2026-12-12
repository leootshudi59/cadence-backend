import type { Instant } from "../time";

/*
 * Everything `evaluateTrip` may read about one trip, as plain domain data.
 *
 * The context is built once, outside the engine, by the service layer (see
 * `TripEvaluationContextLoader`). Rules never query anything: no Prisma,
 * Nest or I/O type appears here, and the current time is a field (`now`)
 * rather than something a rule reads from the clock.
 */

export type EvaluationTripStatus =
  "draft" | "planned" | "ongoing" | "past" | "cancelled";

/** Mirrors the ten persisted booking types, in the engine's own vocabulary. */
export type EvaluationBookingKind =
  | "flight"
  | "train"
  | "bus"
  | "ferry"
  | "car-rental"
  | "transfer"
  | "lodging"
  | "restaurant"
  | "activity"
  | "other";

export type EvaluationBookingStatus = "confirmed" | "pending" | "cancelled";

export type EvaluationInviteStatus = "pending" | "accepted" | "declined";

export type EvaluationTrip = {
  id: string;
  destinationCity: string;
  /** Resolved destination place, when the destination was matched to one. */
  placeId: string | null;
  /** IANA zone of the destination; every trip date below is a date in it. */
  ianaZone: string;
  /** First local calendar date of the trip, `YYYY-MM-DD`, in `ianaZone`. */
  startDate: string;
  /** Last local calendar date of the trip, `YYYY-MM-DD`, in `ianaZone`. */
  endDate: string;
  status: EvaluationTripStatus;
};

/**
 * One end of a booking or leg. `at` is a real instant carrying the IANA zone
 * of the place where it happens, so `at.toISODate()` is the local calendar
 * date *there*, whatever the trip's zone is.
 */
export type EvaluationEndpoint = {
  at: Instant;
  /** Resolved place of this endpoint when known, otherwise null. */
  placeId: string | null;
};

/** One continuous movement, e.g. one flight segment. */
export type EvaluationLeg = {
  departure: EvaluationEndpoint;
  /** Null when the booking records a departure but no arrival. */
  arrival: EvaluationEndpoint | null;
  /**
   * Travelers known to be on this leg, when the booking records them per leg.
   * Absent when it does not; a leg then falls back to its booking's travelers.
   */
  travelerIds?: readonly string[];
};

export type EvaluationBooking = {
  id: string;
  kind: EvaluationBookingKind;
  status: EvaluationBookingStatus;
  title: string;
  /** Booking start: a lodging's check-in, a transport's first departure. */
  start: EvaluationEndpoint;
  /** Booking end: a lodging's check-out, a transport's last arrival. */
  end: EvaluationEndpoint | null;
  /**
   * Movements of a transport booking, in chronological order: one per flight
   * segment, one for a train/bus/ferry/transfer. Empty for every other kind
   * and for a flight whose stored segments could not be read.
   */
  legs: readonly EvaluationLeg[];
  /** Travelers assigned to the booking. */
  travelerIds: readonly string[];
};

export type EvaluationParticipant = {
  travelerId: string;
  inviteStatus: EvaluationInviteStatus;
};

export type TripContext = {
  /** Injected by the caller; the engine never reads the clock. */
  now: Instant;
  trip: EvaluationTrip;
  bookings: readonly EvaluationBooking[];
  participants: readonly EvaluationParticipant[];
};
