import type {
  EvaluationBooking,
  EvaluationBookingKind,
  TripContext,
} from "../context";
import { utcIsoOf, zoneOf, type Instant } from "../../time";
import type { Violation } from "../types";
import type { RuleDefinition } from "./rule";
import {
  activeBookings,
  compareText,
  describeLocal,
  isEvaluableTrip,
  TRANSPORT_KINDS,
} from "./rule-support";

export const OVERLAPPING_BOOKINGS_RULE_ID = "B.OVERLAPPING_BOOKINGS";

/**
 * Booking kinds that occupy a traveler for a fixed span: the traveler has to
 * be at that activity or restaurant, so it cannot overlap anything else that
 * occupies the same traveler.
 */
const PRESENCE_KINDS: ReadonlySet<EvaluationBookingKind> = new Set([
  "activity",
  "restaurant",
]);

/** One span during which a booking occupies some travelers. */
type Occupancy = {
  booking: EvaluationBooking;
  start: Instant;
  end: Instant;
  travelerIds: readonly string[];
};

/**
 * The spans a booking occupies its travelers for:
 * - transport (flight, train, bus, ferry, transfer): one span per leg with a
 *   known arrival, from departure to arrival, for the leg's travelers (else the
 *   booking's). Legs are used one by one, never the whole booking, so a
 *   round-trip flight does not "occupy" the days between its two flights;
 * - activity and restaurant: from start to end, for the booking's travelers;
 * - every other kind (lodging, car rental, other): nothing. A hotel stay or a
 *   car rental is a background state, not a place the traveler must be at a
 *   given minute, so it never conflicts.
 *
 * A span with no end, or whose end is not after its start, has no known
 * duration and is dropped: a duration is never invented. Spans with no
 * traveler are dropped too, since nothing says whom they concern.
 */
function occupanciesOf(booking: EvaluationBooking): Occupancy[] {
  const spans: Occupancy[] = [];

  if (TRANSPORT_KINDS.has(booking.kind)) {
    for (const leg of booking.legs) {
      if (leg.arrival === null) continue;
      spans.push({
        booking,
        start: leg.departure.at,
        end: leg.arrival.at,
        travelerIds: leg.travelerIds ?? booking.travelerIds,
      });
    }
  } else if (PRESENCE_KINDS.has(booking.kind) && booking.end !== null) {
    spans.push({
      booking,
      start: booking.start.at,
      end: booking.end.at,
      travelerIds: booking.travelerIds,
    });
  }

  return spans.filter(
    (span) =>
      span.end.toMillis() > span.start.toMillis() &&
      span.travelerIds.length > 0,
  );
}

function sharedTravelers(
  left: readonly string[],
  right: readonly string[],
): string[] {
  const rightSet = new Set(right);
  return [...new Set(left.filter((id) => rightSet.has(id)))].sort(compareText);
}

/** A moment where two spans of two different bookings overlap. */
type Overlap = {
  start: Instant;
  end: Instant;
  travelerIds: string[];
};

function violationFor(
  first: EvaluationBooking,
  second: EvaluationBooking,
  overlaps: readonly Overlap[],
): Violation {
  const ordered = [...overlaps].sort(
    (left, right) =>
      left.start.toMillis() - right.start.toMillis() ||
      left.end.toMillis() - right.end.toMillis(),
  );
  const earliest = ordered[0];

  if (earliest === undefined) {
    throw new Error("An overlap violation needs at least one overlap");
  }

  return {
    ruleId: OVERLAPPING_BOOKINGS_RULE_ID,
    severity: "blocking",
    message: `"${first.title}" and "${second.title}" overlap from ${describeLocal(earliest.start)} to ${describeLocal(earliest.end)} for at least one shared traveler.`,
    affectedTravelers: [
      ...new Set(ordered.flatMap((overlap) => overlap.travelerIds)),
    ].sort(compareText),
    relatedBookingIds: [first.id, second.id],
    suggestion:
      "Move one of the two bookings so the shared traveler is not in two places at once.",
    anchor: {
      kind: "instant",
      at: utcIsoOf(earliest.start),
      ianaZone: zoneOf(earliest.start),
    },
  };
}

/**
 * B.OVERLAPPING_BOOKINGS — two bookings that occupy the same traveler at the
 * same time.
 *
 * Applies when ALL of these hold; otherwise nothing is reported:
 * - the trip is not `past` or `cancelled` (drafts are evaluated);
 * - both bookings are not cancelled and are of a kind that can conflict:
 *   flight, train, bus, ferry, transfer, activity or restaurant. These occupy
 *   a traveler for a fixed span ({@link occupanciesOf}); nothing else does.
 *   Lodging, car rentals and "other" bookings are background state and never
 *   conflict — a hotel stay overlapping a flight or an activity is normal, and
 *   two overlapping lodging stays are deliberately not judged yet;
 * - both spans have a known start and end after it (no invented durations);
 * - the two spans share at least one traveler, using the legs' or the
 *   booking's assigned travelers. Bookings with no assigned traveler are never
 *   compared, because nothing says whom they concern, and bookings for
 *   different travelers do not conflict.
 *
 * Spans are half-open and compared on UTC instants, so zones, midnight and
 * daylight saving cannot distort them: a span that ends at the very moment
 * another begins does not overlap it. A booking is never compared with itself.
 * One violation is reported per pair of bookings, for their earliest overlap,
 * with every traveler they share while overlapping; it is `blocking` because a
 * traveler cannot be in two places at once.
 */
export const overlappingBookingsRule: RuleDefinition = {
  id: OVERLAPPING_BOOKINGS_RULE_ID,
  family: "B",
  evaluate(ctx: TripContext): Violation[] {
    if (!isEvaluableTrip(ctx)) return [];

    const spans = activeBookings(ctx)
      .flatMap(occupanciesOf)
      .sort(
        (left, right) =>
          left.start.toMillis() - right.start.toMillis() ||
          compareText(left.booking.id, right.booking.id) ||
          left.end.toMillis() - right.end.toMillis(),
      );

    const overlapsByPair = new Map<
      string,
      { first: EvaluationBooking; second: EvaluationBooking; list: Overlap[] }
    >();

    for (let i = 0; i < spans.length; i += 1) {
      const earlier = spans[i];
      if (earlier === undefined) continue;

      for (let j = i + 1; j < spans.length; j += 1) {
        const later = spans[j];
        if (later === undefined) continue;

        // Sorted by start: once a span starts at or after `earlier` ends,
        // every following span does too.
        if (later.start.toMillis() >= earlier.end.toMillis()) break;
        if (later.booking.id === earlier.booking.id) continue;

        const travelerIds = sharedTravelers(
          earlier.travelerIds,
          later.travelerIds,
        );
        if (travelerIds.length === 0) continue;

        const [first, second] =
          compareText(earlier.booking.id, later.booking.id) <= 0
            ? [earlier.booking, later.booking]
            : [later.booking, earlier.booking];
        const key = `${first.id}|${second.id}`;
        const entry = overlapsByPair.get(key) ?? {
          first,
          second,
          list: [],
        };

        entry.list.push({
          start: later.start,
          end:
            later.end.toMillis() <= earlier.end.toMillis()
              ? later.end
              : earlier.end,
          travelerIds,
        });
        overlapsByPair.set(key, entry);
      }
    }

    return [...overlapsByPair.values()].map((entry) =>
      violationFor(entry.first, entry.second, entry.list),
    );
  },
};
