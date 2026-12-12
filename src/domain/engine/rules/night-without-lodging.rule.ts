import type { EvaluationBooking, TripContext } from "../context";
import { fromDayNumber, localDateOf, toDayNumber } from "../../time";
import type { Violation } from "../types";
import type { RuleDefinition } from "./rule";
import {
  acceptedTravelerIds,
  activeBookings,
  compareText,
  isEvaluableTrip,
  TRANSPORT_KINDS,
} from "./rule-support";

export const NIGHT_WITHOUT_LODGING_RULE_ID = "A.NIGHT_WITHOUT_LODGING";

/**
 * A half-open range of day numbers `[from, to)`. A night is identified by the
 * local calendar date it *starts* on: "the night of 2027-06-04" is the night
 * from the evening of 2027-06-04 to the morning of 2027-06-05.
 */
type NightRange = { from: number; to: number };

type LodgingStay = { booking: EvaluationBooking; nights: NightRange };

/**
 * Nights a lodging booking covers: every night `D` with
 * `check-in date <= D < check-out date`.
 *
 * Both dates are read in the zone of the lodging's own endpoint, because a
 * guest sleeps on the hotel's calendar — not the trip's and not UTC's. A
 * lodging with no check-out is open-ended: it covers every night from its
 * check-in on, since its length is unknown and guessing would raise a false
 * alarm.
 */
function lodgingNights(booking: EvaluationBooking): NightRange {
  return {
    from: toDayNumber(localDateOf(booking.start.at)),
    to:
      booking.end === null
        ? Number.POSITIVE_INFINITY
        : toDayNumber(localDateOf(booking.end.at)),
  };
}

/**
 * Nights spent in transit: for every leg of a transport booking with a known
 * arrival, every night `D` with `departure date <= D < arrival date`, each
 * date read in the zone of its own endpoint. A leg is read on its own, so a
 * round-trip flight booking covers its two crossings, not the days between.
 */
function transitNights(booking: EvaluationBooking): NightRange[] {
  if (!TRANSPORT_KINDS.has(booking.kind)) return [];

  return booking.legs.flatMap((leg) =>
    leg.arrival === null
      ? []
      : [
          {
            from: toDayNumber(localDateOf(leg.departure.at)),
            to: toDayNumber(localDateOf(leg.arrival.at)),
          },
        ],
  );
}

/** The parts of `range` that no `covering` range overlaps, in order. */
function uncoveredNights(
  range: NightRange,
  covering: readonly NightRange[],
): NightRange[] {
  const ordered = covering
    .filter((candidate) => candidate.to > candidate.from)
    .sort((left, right) => left.from - right.from || left.to - right.to);

  const gaps: NightRange[] = [];
  let cursor = range.from;

  for (const candidate of ordered) {
    if (cursor >= range.to) break;
    if (candidate.from > cursor) {
      gaps.push({ from: cursor, to: Math.min(candidate.from, range.to) });
    }
    cursor = Math.max(cursor, candidate.to);
  }

  if (cursor < range.to) gaps.push({ from: cursor, to: range.to });

  return gaps;
}

function violationFor(
  gap: NightRange,
  stays: readonly LodgingStay[],
  affectedTravelers: string[],
): Violation {
  const first = fromDayNumber(gap.from);
  const last = fromDayNumber(gap.to - 1);
  const nightCount = gap.to - gap.from;

  // The stays that end where the gap begins or begin right after it: the two
  // bookings the gap sits between.
  const relatedBookingIds = stays
    .filter(
      (stay) => stay.nights.to === gap.from || stay.nights.from === gap.to,
    )
    .map((stay) => stay.booking.id)
    .sort(compareText);

  return {
    ruleId: NIGHT_WITHOUT_LODGING_RULE_ID,
    severity: "warning",
    message:
      nightCount === 1
        ? `No lodging covers the night of ${first}, and no overnight transport spans it.`
        : `No lodging covers the ${String(nightCount)} nights from ${first} to ${last}, and no overnight transport spans them.`,
    affectedTravelers,
    relatedBookingIds,
    suggestion:
      nightCount === 1
        ? `Book accommodation for the night of ${first}, or add the overnight transport that covers it.`
        : `Book accommodation for the nights from ${first} to ${last}, or add the overnight transport that covers them.`,
    anchor: { kind: "date-range", from: first, to: last },
  };
}

/**
 * A.NIGHT_WITHOUT_LODGING — a night of the trip that no lodging covers and
 * that is not spent in transit.
 *
 * Applies when ALL of these hold; otherwise nothing is reported:
 * - the trip is not `past` or `cancelled` (drafts are evaluated);
 * - the trip has at least one non-cancelled booking (an empty trip has not
 *   been started, so there is nothing to verify yet);
 * - the trip's end date is after its start date (a one-day trip has no night).
 *
 * The nights of the trip are the local dates `startDate` to `endDate - 1`,
 * both inclusive, in the trip's zone. Night `D` is covered when a
 * non-cancelled lodging booking has `check-in date <= D < check-out date`, or
 * when a non-cancelled transport leg has `departure date <= D < arrival date`
 * (an overnight flight, train, bus, ferry or transfer). Dates are compared as
 * calendar dates, each read in the zone of its own booking endpoint, never in
 * UTC. Pending and needs-review bookings count; only cancelled ones do not.
 *
 * Consecutive uncovered nights are reported as one violation with a
 * `date-range` anchor. A check-in after midnight is read literally: a 01:00
 * check-in on the 5th starts the night of the 5th, not of the 4th.
 */
export const nightWithoutLodgingRule: RuleDefinition = {
  id: NIGHT_WITHOUT_LODGING_RULE_ID,
  family: "A",
  evaluate(ctx: TripContext): Violation[] {
    if (!isEvaluableTrip(ctx)) return [];

    const bookings = activeBookings(ctx);
    if (bookings.length === 0) return [];

    const nights: NightRange = {
      from: toDayNumber(ctx.trip.startDate),
      to: toDayNumber(ctx.trip.endDate),
    };
    if (nights.to <= nights.from) return [];

    const stays: LodgingStay[] = bookings
      .filter((booking) => booking.kind === "lodging")
      .map((booking) => ({ booking, nights: lodgingNights(booking) }));

    const covering = [
      ...stays.map((stay) => stay.nights),
      ...bookings.flatMap(transitNights),
    ];

    const travelers = acceptedTravelerIds(ctx);

    return uncoveredNights(nights, covering).map((gap) =>
      violationFor(gap, stays, travelers),
    );
  },
};
