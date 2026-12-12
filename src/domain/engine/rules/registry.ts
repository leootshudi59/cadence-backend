import { missingOutboundRule } from "./missing-outbound.rule";
import { missingReturnRule } from "./missing-return.rule";
import { nightWithoutLodgingRule } from "./night-without-lodging.rule";
import type { RuleDefinition } from "./rule";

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
 * never `blocking`.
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
];
