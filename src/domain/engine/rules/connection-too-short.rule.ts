import type { EvaluationBooking, EvaluationLeg, TripContext } from "../context";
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

export const CONNECTION_TOO_SHORT_RULE_ID = "B.CONNECTION_TOO_SHORT";

/**
 * PROVISIONAL threshold: a connection shorter than this many minutes is risky
 * and reported as a `warning`. A placeholder until real minimum connection
 * times (per airport, domestic vs international) are sourced.
 */
export const CONNECTION_RISKY_BELOW_MINUTES = 60;

/**
 * PROVISIONAL threshold: a connection shorter than this many minutes is
 * treated as infeasible and reported as `blocking`, the highest severity. A
 * placeholder, like {@link CONNECTION_RISKY_BELOW_MINUTES}.
 */
export const CONNECTION_INFEASIBLE_BELOW_MINUTES = 45;

const MILLISECONDS_PER_MINUTE = 60_000;

function legTravelers(leg: EvaluationLeg, booking: EvaluationBooking) {
  return leg.travelerIds ?? booking.travelerIds;
}

function describeConnection(
  booking: EvaluationBooking,
  position: number,
  minutes: number,
  arrivalAt: Instant,
  departureAt: Instant,
): string {
  const arrives = describeLocal(arrivalAt);
  const departs = describeLocal(departureAt);
  const legBefore = String(position + 1);
  const legAfter = String(position + 2);

  if (minutes <= 0) {
    const early =
      minutes === 0
        ? "at the very moment"
        : `${String(Math.floor(-minutes))} minutes before`;

    return `Leg ${legAfter} of "${booking.title}" departs ${departs}, ${early} leg ${legBefore} arrives (${arrives}): there is no time to connect.`;
  }

  return `Connection of ${String(Math.floor(minutes))} minutes between legs ${legBefore} and ${legAfter} of "${booking.title}": arrives ${arrives}, departs ${departs}. Under ${String(CONNECTION_INFEASIBLE_BELOW_MINUTES)} minutes is treated as infeasible and under ${String(CONNECTION_RISKY_BELOW_MINUTES)} as risky.`;
}

function connectionsOf(booking: EvaluationBooking): Violation[] {
  const legs = [...booking.legs].sort(
    (left, right) =>
      left.departure.at.toMillis() - right.departure.at.toMillis(),
  );

  const violations: Violation[] = [];

  for (let position = 0; position + 1 < legs.length; position += 1) {
    const previous = legs[position];
    const next = legs[position + 1];

    if (previous?.arrival == null || next === undefined) continue;

    // Both instants are compared as UTC milliseconds; local times only
    // appear in the message.
    const minutes =
      (next.departure.at.toMillis() - previous.arrival.at.toMillis()) /
      MILLISECONDS_PER_MINUTE;

    if (minutes >= CONNECTION_RISKY_BELOW_MINUTES) continue;

    violations.push({
      ruleId: CONNECTION_TOO_SHORT_RULE_ID,
      severity:
        minutes < CONNECTION_INFEASIBLE_BELOW_MINUTES ? "blocking" : "warning",
      message: describeConnection(
        booking,
        position,
        minutes,
        previous.arrival.at,
        next.departure.at,
      ),
      affectedTravelers: [
        ...new Set([
          ...legTravelers(previous, booking),
          ...legTravelers(next, booking),
        ]),
      ].sort(compareText),
      relatedBookingIds: [booking.id],
      suggestion: `Allow at least ${String(CONNECTION_RISKY_BELOW_MINUTES)} minutes between the two legs, or rebook so the connection is longer.`,
      anchor: {
        kind: "instant",
        at: utcIsoOf(previous.arrival.at),
        ianaZone: zoneOf(previous.arrival.at),
      },
    });
  }

  return violations;
}

/**
 * B.CONNECTION_TOO_SHORT — too little time between two consecutive legs of the
 * same multi-leg transport booking.
 *
 * Applies when ALL of these hold; otherwise nothing is reported:
 * - the trip is not `past` or `cancelled` (drafts are evaluated);
 * - the booking is not cancelled and is a transport booking (flight, train,
 *   bus, ferry or transfer) with at least two legs. Only legs of ONE booking
 *   are ever compared: two unrelated bookings are never a "connection", even
 *   if one arrives where the other leaves (that is the transfer-feasibility
 *   question, which needs routing data and is out of scope);
 * - the earlier leg has a recorded arrival. A leg with no arrival has no known
 *   duration and is skipped — a duration is never invented.
 *
 * The connection time is `next departure - previous arrival`, computed on UTC
 * instants so zones and daylight saving cannot distort it; messages show the
 * local times. Legs are taken in departure order. Thresholds are PROVISIONAL
 * named constants: under {@link CONNECTION_INFEASIBLE_BELOW_MINUTES} (45) is
 * `blocking`, under {@link CONNECTION_RISKY_BELOW_MINUTES} (60) is `warning`,
 * 60 or more is fine. The boundaries are exact: 44 min is blocking, 45 and 59
 * are warnings, 60 is silent. A next leg that departs before the previous one
 * arrives is the extreme case (no connection at all) and is `blocking`.
 *
 * Travelers: those recorded on the two legs, else on the booking.
 */
export const connectionTooShortRule: RuleDefinition = {
  id: CONNECTION_TOO_SHORT_RULE_ID,
  family: "B",
  evaluate(ctx: TripContext): Violation[] {
    if (!isEvaluableTrip(ctx)) return [];

    return activeBookings(ctx)
      .filter((booking) => TRANSPORT_KINDS.has(booking.kind))
      .flatMap(connectionsOf);
  },
};
