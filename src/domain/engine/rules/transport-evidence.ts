import type { TripContext } from "../context";
import { localDateOf, toDayNumber } from "../../time";
import { activeBookings, compareText, INTERCITY_KINDS } from "./rule-support";

/**
 * Whether the trip has an outbound or return journey, as far as its bookings
 * can tell:
 *
 * - `present`: a booking proves it.
 * - `absent`: transport is booked, nothing can be the journey, and no booking
 *   is ambiguous. This is the only verdict that justifies a violation.
 * - `undecided`: the data cannot settle it. Rules emit nothing.
 */
export type JourneyVerdict = "present" | "absent" | "undecided";

export type TransportEvidence = {
  outbound: JourneyVerdict;
  return: JourneyVerdict;
  /** Non-cancelled intercity transport bookings, sorted by id. */
  bookingIds: string[];
};

/**
 * How many days around the trip's first and last date an in-zone leg can
 * still be the outbound or the return. A leg that arrives on the first day or
 * the day after, or departs on the last day or the day before, is a plausible
 * way in or out; a hop in the middle of the trip is not.
 */
const EDGE_WINDOW_DAYS = 1;

/**
 * Decides, from the bookings alone, whether a trip has an outbound and a
 * return journey. Used by `A.MISSING_OUTBOUND` and `A.MISSING_RETURN`.
 *
 * Only non-cancelled flight, train, bus and ferry bookings are looked at. A
 * flight is read leg by leg, so a round-trip booking counts as one journey in
 * and one journey out. Let `Z` be the trip's IANA zone, `S` its first date
 * and `E` its last date, and compare zones by name:
 *
 * - A leg that departs outside `Z` and arrives in `Z` is an outbound.
 * - A leg that departs in `Z` and arrives outside `Z` is a return.
 * - A leg that departs and arrives in `Z` ("internal") proves neither, because
 *   the traveler may simply live in the same zone (Lyon to Paris). It leaves
 *   the outbound `undecided` when it arrives on or before `S + 1` day, and the
 *   return `undecided` when it departs on or after `E - 1` day. Elsewhere in
 *   the trip it is an ordinary hop and is ignored.
 * - A leg with no recorded arrival is ambiguous in the same two windows, using
 *   its departure date.
 * - A transport booking whose legs are unknown makes both `undecided`.
 * - A leg that touches neither side of `Z` is ignored.
 *
 * If there is no such transport booking at all, both are `undecided`: the trip
 * may be reached by car or on foot, or its transport may simply not have been
 * entered yet. Cancelled bookings are ignored; pending and needs-review ones
 * count. The date of a crossing leg is not checked here; whether a journey is
 * correctly timed belongs to the temporality rules.
 */
export function assessTransport(ctx: TripContext): TransportEvidence {
  const bookings = activeBookings(ctx).filter((booking) =>
    INTERCITY_KINDS.has(booking.kind),
  );
  const bookingIds = bookings.map((booking) => booking.id).sort(compareText);

  if (bookings.length === 0) {
    return { outbound: "undecided", return: "undecided", bookingIds };
  }

  const zone = ctx.trip.ianaZone;
  const outboundWindowEnd = toDayNumber(ctx.trip.startDate) + EDGE_WINDOW_DAYS;
  const returnWindowStart = toDayNumber(ctx.trip.endDate) - EDGE_WINDOW_DAYS;

  let outboundPresent = false;
  let returnPresent = false;
  let outboundAmbiguous = false;
  let returnAmbiguous = false;

  for (const booking of bookings) {
    if (booking.legs.length === 0) {
      outboundAmbiguous = true;
      returnAmbiguous = true;
      continue;
    }

    for (const leg of booking.legs) {
      const departsInZone = leg.departure.at.zoneName === zone;
      const departureDay = toDayNumber(localDateOf(leg.departure.at));

      if (leg.arrival === null) {
        if (departureDay <= outboundWindowEnd) outboundAmbiguous = true;
        if (departureDay >= returnWindowStart) returnAmbiguous = true;
        continue;
      }

      const arrivesInZone = leg.arrival.at.zoneName === zone;
      const arrivalDay = toDayNumber(localDateOf(leg.arrival.at));

      if (!departsInZone && arrivesInZone) {
        outboundPresent = true;
      } else if (departsInZone && !arrivesInZone) {
        returnPresent = true;
      } else if (departsInZone && arrivesInZone) {
        if (arrivalDay <= outboundWindowEnd) outboundAmbiguous = true;
        if (departureDay >= returnWindowStart) returnAmbiguous = true;
      }
    }
  }

  return {
    outbound: verdict(outboundPresent, outboundAmbiguous),
    return: verdict(returnPresent, returnAmbiguous),
    bookingIds,
  };
}

function verdict(present: boolean, ambiguous: boolean): JourneyVerdict {
  if (present) return "present";
  return ambiguous ? "undecided" : "absent";
}
