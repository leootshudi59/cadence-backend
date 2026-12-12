import type {
  EvaluationBooking,
  EvaluationEndpoint,
  TripContext,
} from "../context";
import {
  fromDayNumber,
  localDateOf,
  toDayNumber,
  utcOffsetMinutesAtStartOfDate,
  zoneOf,
} from "../../time";
import type { Violation } from "../types";
import type { RuleDefinition } from "./rule";
import {
  acceptedTravelerIds,
  activeBookings,
  compareText,
  isEvaluableTrip,
  TRANSPORT_KINDS,
} from "./rule-support";

export const TIMEZONE_SHIFT_RULE_ID = "B.TIMEZONE_SHIFT_DURING_TRIP";

/**
 * The most local dates scanned from the trip's first day. A trip is days or
 * weeks long; the cap only keeps a mistyped end date (the year 2999) from
 * turning one request into a very long loop.
 */
const MAX_SCANNED_DAYS = 366;

/** Inclusive range of day numbers, in some zone's local calendar. */
type DaySpan = { from: number; to: number };

function dayOf(endpoint: EvaluationEndpoint): number {
  return toDayNumber(localDateOf(endpoint.at));
}

/**
 * Where the group is, other than in transit: for every non-transport booking,
 * the local days it occupies in each zone it touches. A booking whose start
 * and end are in the same zone occupies the whole span between them; if they
 * are in different zones, each end counts only for its own day.
 */
function presenceByZone(
  bookings: readonly EvaluationBooking[],
): Map<string, DaySpan[]> {
  const presence = new Map<string, DaySpan[]>();
  const add = (zone: string, span: DaySpan) => {
    presence.set(zone, [...(presence.get(zone) ?? []), span]);
  };

  for (const booking of bookings) {
    if (TRANSPORT_KINDS.has(booking.kind)) continue;

    const start = dayOf(booking.start);

    const startZone = zoneOf(booking.start.at);

    if (booking.end === null) {
      add(startZone, { from: start, to: start });
    } else if (zoneOf(booking.end.at) === startZone) {
      add(startZone, { from: start, to: Math.max(start, dayOf(booking.end)) });
    } else {
      add(startZone, { from: start, to: start });
      const end = dayOf(booking.end);
      add(zoneOf(booking.end.at), { from: end, to: end });
    }
  }

  return presence;
}

/** Bookings with something happening on `day` in `zone`, sorted by id. */
function bookingsTouching(
  bookings: readonly EvaluationBooking[],
  zone: string,
  day: number,
): string[] {
  return bookings
    .filter((booking) => {
      const points = [
        booking.start,
        ...(booking.end === null ? [] : [booking.end]),
        ...booking.legs.flatMap((leg) =>
          leg.arrival === null ? [leg.departure] : [leg.departure, leg.arrival],
        ),
      ].filter((endpoint) => zoneOf(endpoint.at) === zone);

      const spansDay =
        booking.end !== null &&
        zoneOf(booking.start.at) === zone &&
        zoneOf(booking.end.at) === zone &&
        dayOf(booking.start) <= day &&
        day <= dayOf(booking.end);

      return spansDay || points.some((point) => dayOf(point) === day);
    })
    .map((booking) => booking.id)
    .sort(compareText);
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const absolute = Math.abs(minutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const rest = String(absolute % 60).padStart(2, "0");

  return `${sign}${hours}:${rest}`;
}

/**
 * B.TIMEZONE_SHIFT_DURING_TRIP — the clocks of a place change while the group
 * is on the trip. Informational: nothing is wrong, but durations, alarms and
 * "same time tomorrow" plans that span the change are off by the shift.
 *
 * Applies when ALL of these hold; otherwise nothing is reported:
 * - the trip is not `past` or `cancelled` (drafts are evaluated);
 * - the trip has at least one non-cancelled booking (an empty trip has nothing
 *   to be thrown off);
 * - a zone's UTC offset differs between the start of one local date and the
 *   start of the next (a daylight-saving transition, or any other clock
 *   change), and that date lies within the trip's first and last date.
 *
 * Which zones count: the trip's own zone always, over the whole trip; any
 * other zone only if a non-transport booking (lodging, activity, restaurant,
 * car rental, other) places the group there on that very date. Zones that are
 * only flown over or changed planes in are ignored. At most the first
 * {@link MAX_SCANNED_DAYS} days are scanned. A change exactly at local
 * midnight is attributed to the date that ends there.
 *
 * The date is the zone's own local date, so for a place other than the
 * trip's it is that place's calendar date. Severity is `info`. Related
 * bookings are those with something happening in that zone that day.
 */
export const timezoneShiftDuringTripRule: RuleDefinition = {
  id: TIMEZONE_SHIFT_RULE_ID,
  family: "B",
  evaluate(ctx: TripContext): Violation[] {
    if (!isEvaluableTrip(ctx)) return [];

    const bookings = activeBookings(ctx);
    if (bookings.length === 0) return [];

    const first = toDayNumber(ctx.trip.startDate);
    const lastScanned = Math.min(
      toDayNumber(ctx.trip.endDate),
      first + MAX_SCANNED_DAYS - 1,
    );
    if (lastScanned < first) return [];

    const presence = presenceByZone(bookings);
    const zones = [...new Set([ctx.trip.ianaZone, ...presence.keys()])].sort(
      compareText,
    );
    const travelers = acceptedTravelerIds(ctx);
    const violations: Violation[] = [];

    for (const zone of zones) {
      const spans = presence.get(zone) ?? [];
      let before = utcOffsetMinutesAtStartOfDate(fromDayNumber(first), zone);

      for (let day = first; day <= lastScanned; day += 1) {
        const after = utcOffsetMinutesAtStartOfDate(
          fromDayNumber(day + 1),
          zone,
        );

        const groupIsThere =
          zone === ctx.trip.ianaZone ||
          spans.some((span) => span.from <= day && day <= span.to);

        if (after !== before && groupIsThere) {
          const date = fromDayNumber(day);
          const hours = 24 - (after - before) / 60;

          violations.push({
            ruleId: TIMEZONE_SHIFT_RULE_ID,
            severity: "info",
            message: `Clocks in ${zone} change on ${date}: the UTC offset goes from ${formatOffset(before)} to ${formatOffset(after)}, so that day lasts ${String(hours)} hours.`,
            affectedTravelers: travelers,
            relatedBookingIds: bookingsTouching(bookings, zone, day),
            suggestion:
              "Check durations, alarms and plans that run across the change.",
            anchor: { kind: "date", date },
          });
        }

        before = after;
      }
    }

    return violations;
  },
};
