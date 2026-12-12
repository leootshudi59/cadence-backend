import { formatInZone, zoneOf, type Instant } from "../../time";
import type {
  EvaluationBooking,
  EvaluationBookingKind,
  TripContext,
} from "../context";

/** Booking kinds that move travelers between two places. */
export const TRANSPORT_KINDS: ReadonlySet<EvaluationBookingKind> = new Set([
  "flight",
  "train",
  "bus",
  "ferry",
  "transfer",
]);

/**
 * Transport kinds that can bring a traveler *to* a destination or *home from*
 * it. A local `transfer` (airport shuttle, taxi) never does on its own, and a
 * `car-rental` is not a movement at all.
 */
export const INTERCITY_KINDS: ReadonlySet<EvaluationBookingKind> = new Set([
  "flight",
  "train",
  "bus",
  "ferry",
]);

/**
 * Whether family A should look at this trip at all.
 *
 * `draft`, `planned` and `ongoing` trips are evaluated: a draft is still being
 * built, and the gaps in it are exactly what the traveler wants to see. `past`
 * trips can no longer be completed and `cancelled` trips are not going to
 * happen, so reporting gaps there would be noise.
 */
export function isEvaluableTrip(ctx: TripContext): boolean {
  return ctx.trip.status !== "past" && ctx.trip.status !== "cancelled";
}

/** Bookings that still count: everything except `cancelled`. */
export function activeBookings(ctx: TripContext): EvaluationBooking[] {
  return ctx.bookings.filter((booking) => booking.status !== "cancelled");
}

/** Accepted participants' traveler ids, unique and sorted. */
export function acceptedTravelerIds(ctx: TripContext): string[] {
  const ids = new Set(
    ctx.participants
      .filter((participant) => participant.inviteStatus === "accepted")
      .map((participant) => participant.travelerId),
  );

  return [...ids].sort(compareText);
}

/** Locale-independent, deterministic string order (UTF-16 code units). */
export function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Wall-clock time of an instant in its own zone, for messages:
 * `2027-04-01 14:50 (Europe/Helsinki)`.
 */
export function describeLocal(instant: Instant): string {
  const zone = zoneOf(instant);
  return `${formatInZone(instant, zone)} (${zone})`;
}
