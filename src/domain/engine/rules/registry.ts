import { connectionTooShortRule } from "./connection-too-short.rule";
import { missingOutboundRule } from "./missing-outbound.rule";
import { missingReturnRule } from "./missing-return.rule";
import { nightWithoutLodgingRule } from "./night-without-lodging.rule";
import { overlappingBookingsRule } from "./overlapping-bookings.rule";
import type { RuleDefinition } from "./rule";
import { timezoneShiftDuringTripRule } from "./timezone-shift-during-trip.rule";

/**
 * Every rule `evaluateTrip` runs, grouped by family. Add a rule by writing its
 * file and listing it here; nothing else registers rules.
 *
 * Order here is irrelevant: `evaluateTrip` sorts the violations itself.
 *
 * Severity principle: `blocking` is reserved for bookings that cannot
 * physically happen as entered (family B: a connection that cannot be made,
 * bookings that overlap, a transit that is impossible). A completeness gap
 * (family A) is something still to do or to confirm — the group may be staying
 * with friends or travelling by car — so family A rules report `warning`,
 * never `blocking`. Family B reports `blocking` only for what cannot happen as
 * entered (a connection under the infeasible threshold, a traveler booked in
 * two places at once), `warning` for what is risky, and `info` for what is
 * merely worth knowing (a clock change).
 */
export const RULES: readonly RuleDefinition[] = [
  /**
   * A.NIGHT_WITHOUT_LODGING (`warning`) — applies to trips that are not `past`
   * or `cancelled` (drafts included), with at least one non-cancelled booking
   * and at least one night. Reports each run of nights covered by neither a
   * lodging stay nor an overnight transport leg.
   */
  nightWithoutLodgingRule,
  /**
   * A.MISSING_OUTBOUND (`warning`) — applies to trips that are not `past` or
   * `cancelled` (drafts included), with at least one non-cancelled flight,
   * train, bus or ferry. Reports when none of that transport can be the way in
   * (and none is ambiguous).
   */
  missingOutboundRule,
  /**
   * A.MISSING_RETURN (`warning`) — same applicability as A.MISSING_OUTBOUND.
   * Reports when none of that transport can be the way out (and none is
   * ambiguous).
   */
  missingReturnRule,
  /**
   * B.CONNECTION_TOO_SHORT (`blocking` under 45 min, `warning` under 60; both
   * provisional) — applies to trips that are not `past` or `cancelled`, for
   * consecutive legs of the same non-cancelled multi-leg transport booking
   * whose earlier leg has a recorded arrival. Never compares two bookings.
   */
  connectionTooShortRule,
  /**
   * B.OVERLAPPING_BOOKINGS (`blocking`) — applies to trips that are not `past`
   * or `cancelled`, for non-cancelled flight, train, bus, ferry, transfer,
   * activity and restaurant spans with a known start and end that overlap for
   * at least one shared traveler. Lodging, car rentals and "other" bookings
   * never conflict; bookings with no assigned traveler are not compared.
   */
  overlappingBookingsRule,
  /**
   * B.TIMEZONE_SHIFT_DURING_TRIP (`info`) — applies to trips that are not
   * `past` or `cancelled`, with at least one non-cancelled booking, when the
   * clocks of the trip's zone (or of another zone the group is booked in that
   * day) change between the trip's first and last date.
   */
  timezoneShiftDuringTripRule,
];
