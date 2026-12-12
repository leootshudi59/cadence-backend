import type { TripContext } from "../context";
import type { Violation } from "../types";
import type { RuleDefinition } from "./rule";
import { acceptedTravelerIds, isEvaluableTrip } from "./rule-support";
import { assessTransport } from "./transport-evidence";

export const MISSING_RETURN_RULE_ID = "A.MISSING_RETURN";

/**
 * A.MISSING_RETURN — transport is booked for the trip, but none of it takes
 * the group back out of the destination.
 *
 * Applies when ALL of these hold; otherwise nothing is reported:
 * - the trip is not `past` or `cancelled` (drafts are evaluated);
 * - at least one non-cancelled flight, train, bus or ferry booking exists (a
 *   trip with no such booking is not judged: it may be left by car or on
 *   foot, or its transport may not have been entered yet);
 * - `assessTransport` returns `absent` for the return: no leg departs in the
 *   trip's zone and arrives outside it, and no in-zone or open-ended leg near
 *   the last day could be the way out.
 *
 * The full definition of "has a return" — legs, zones, the one-day edge window
 * and what is left undecided — is on `assessTransport`.
 */
export const missingReturnRule: RuleDefinition = {
  id: MISSING_RETURN_RULE_ID,
  family: "A",
  evaluate(ctx: TripContext): Violation[] {
    if (!isEvaluableTrip(ctx)) return [];

    const evidence = assessTransport(ctx);
    if (evidence.return !== "absent") return [];

    const { destinationCity, endDate, ianaZone } = ctx.trip;

    return [
      {
        ruleId: MISSING_RETURN_RULE_ID,
        severity: "warning",
        message: `Transport is booked for this trip, but none of it leaves ${ianaZone}: no return journey from ${destinationCity} was found.`,
        affectedTravelers: acceptedTravelerIds(ctx),
        relatedBookingIds: evidence.bookingIds,
        suggestion: `Add the transport that brings the group back from ${destinationCity}.`,
        anchor: { kind: "date", date: endDate },
      },
    ];
  },
};
