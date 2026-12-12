import { startOfLocalDateUtcIso, utcIsoOf } from "../time";
import type { TripContext } from "./context";
import { compareText } from "./rules/rule-support";
import type { Violation, ViolationAnchor, ViolationSeverity } from "./types";

const SEVERITY_RANK: Record<ViolationSeverity, number> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

/**
 * The moment an anchor points at, as a UTC ISO-8601 string, or null when it
 * has none. Every non-null result has the same fixed width, so comparing the
 * strings compares the moments.
 *
 * - `instant`: its own `at`.
 * - `date` / `date-range`: the start of the (first) local date in the trip's
 *   zone.
 * - `booking`: the booking's start; null if the booking is not in the context.
 */
function anchorTime(
  anchor: ViolationAnchor | undefined,
  ctx: TripContext,
  startByBookingId: ReadonlyMap<string, string>,
): string | null {
  if (anchor === undefined) return null;

  switch (anchor.kind) {
    case "instant":
      return anchor.at;
    case "date":
      return startOfLocalDateUtcIso(anchor.date, ctx.trip.ianaZone);
    case "date-range":
      return startOfLocalDateUtcIso(anchor.from, ctx.trip.ianaZone);
    case "booking":
      return startByBookingId.get(anchor.bookingId) ?? null;
  }
}

/**
 * Orders violations: most severe first, then by anchor time (earliest first,
 * violations with no anchor last), then by rule id. Remaining ties — the same
 * rule at the same moment — fall back to message and related bookings, so the
 * order is total: the same data always lists the same way, whatever order the
 * rules or the bookings arrived in.
 *
 * @param violations Violations in any order.
 * @param ctx The context they were produced from (its trip zone and bookings
 *   place date and booking anchors in time).
 * @returns A new, sorted array.
 */
export function sortViolations(
  violations: readonly Violation[],
  ctx: TripContext,
): Violation[] {
  const startByBookingId = new Map(
    ctx.bookings.map((booking) => [booking.id, utcIsoOf(booking.start.at)]),
  );

  return violations
    .map((violation) => ({
      violation,
      time: anchorTime(violation.anchor, ctx, startByBookingId),
    }))
    .sort((left, right) => {
      const a = left.violation;
      const b = right.violation;

      return (
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        compareAnchorTimes(left.time, right.time) ||
        compareText(a.ruleId, b.ruleId) ||
        compareText(a.message, b.message) ||
        compareText(
          a.relatedBookingIds.join(","),
          b.relatedBookingIds.join(","),
        )
      );
    })
    .map((entry) => entry.violation);
}

function compareAnchorTimes(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return compareText(left, right);
}
