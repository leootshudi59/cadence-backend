import type { TripContext } from "./context";
import { RULES } from "./rules/registry";
import { compareText } from "./rules/rule-support";
import type { Violation, ViolationAnchor, ViolationSeverity } from "./types";

const SEVERITY_RANK: Record<ViolationSeverity, number> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

function anchorKey(anchor: ViolationAnchor | undefined): string {
  if (anchor === undefined) return "";

  switch (anchor.kind) {
    case "date":
      return `1|${anchor.date}`;
    case "date-range":
      return `2|${anchor.from}|${anchor.to}`;
    case "booking":
      return `3|${anchor.bookingId}`;
  }
}

/**
 * Total order on violations: most severe first, then rule id, then anchor,
 * then message and related bookings. Two runs over the same data therefore
 * list violations identically, whatever order the rules or bookings arrived in.
 */
function compareViolations(left: Violation, right: Violation): number {
  return (
    SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity] ||
    compareText(left.ruleId, right.ruleId) ||
    compareText(anchorKey(left.anchor), anchorKey(right.anchor)) ||
    compareText(left.message, right.message) ||
    compareText(
      left.relatedBookingIds.join(","),
      right.relatedBookingIds.join(","),
    )
  );
}

/**
 * Runs every registered rule against one trip's context.
 *
 * Pure and deterministic: the result depends only on `ctx` (including its
 * injected `now`), never on the clock, the environment or the order of
 * `ctx.bookings`. Same input, same output, in the same order.
 *
 * @param ctx Everything known about the trip, already loaded.
 * @returns Violations, most severe first, in a stable order.
 */
export function evaluateTrip(ctx: TripContext): Violation[] {
  return RULES.flatMap((rule) => rule.evaluate(ctx)).sort(compareViolations);
}
