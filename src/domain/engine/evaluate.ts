import type { TripContext } from "./context";
import { RULES } from "./rules/registry";
import type { Violation } from "./types";
import { sortViolations } from "./violation-order";

/**
 * Runs every registered rule against one trip's context.
 *
 * Pure and deterministic: the result depends only on `ctx` (including its
 * injected `now`), never on the clock, the environment or the order of
 * `ctx.bookings`. Same input, same output, in the same order.
 *
 * @param ctx Everything known about the trip, already loaded.
 * @returns Violations ordered by severity, then anchor time, then rule id.
 */
export function evaluateTrip(ctx: TripContext): Violation[] {
  return sortViolations(
    RULES.flatMap((rule) => rule.evaluate(ctx)),
    ctx,
  );
}
