import type { TripContext } from "../context";
import type { Violation } from "../types";
import type { RuleDefinition } from "./rule";
import { acceptedTravelerIds, isEvaluableTrip } from "./rule-support";
import { assessTransport } from "./transport-evidence";

export const MISSING_OUTBOUND_RULE_ID = "A.MISSING_OUTBOUND";

/**
 * A.MISSING_OUTBOUND — transport is booked for the trip, but none of it brings
 * the group to the destination.
 *
 * Applies when ALL of these hold; otherwise nothing is reported:
 * - the trip is not `past` or `cancelled` (drafts are evaluated);
 * - at least one non-cancelled flight, train, bus or ferry booking exists (a
 *   trip with no such booking is not judged: it may be reached by car or on
 *   foot, or its transport may not have been entered yet);
 * - `assessTransport` returns `absent` for the outbound: no leg departs
 *   outside the trip's zone and arrives in it, and no in-zone or open-ended
 *   leg near the first day could be the way in.
 *
 * The full definition of "has an outbound" — legs, zones, the one-day edge
 * window and what is left undecided — is on `assessTransport`.
 */
export const missingOutboundRule: RuleDefinition = {
  id: MISSING_OUTBOUND_RULE_ID,
  family: "A",
  evaluate(ctx: TripContext): Violation[] {
    if (!isEvaluableTrip(ctx)) return [];

    const evidence = assessTransport(ctx);
    if (evidence.outbound !== "absent") return [];

    const { destinationCity, ianaZone, startDate } = ctx.trip;

    return [
      {
        ruleId: MISSING_OUTBOUND_RULE_ID,
        severity: "warning",
        message: `Transport is booked for this trip, but none of it arrives in ${ianaZone}: no outbound journey to ${destinationCity} was found.`,
        affectedTravelers: acceptedTravelerIds(ctx),
        relatedBookingIds: evidence.bookingIds,
        suggestion: `Add the transport that takes the group to ${destinationCity}.`,
        anchor: { kind: "date", date: startDate },
      },
    ];
  },
};
