/** The three severities of PRODUCT.md's Violation type, most severe first. */
export type ViolationSeverity = "blocking" | "warning" | "info";

/**
 * Where a violation sits on the trip, so a client can place it without
 * parsing the message.
 *
 * - `date`: one local calendar date (`YYYY-MM-DD`) in the trip's time zone —
 *   or in the place's own zone when the violation is about that place's clocks
 *   (B.TIMEZONE_SHIFT_DURING_TRIP).
 * - `date-range`: an inclusive range of local calendar dates in the trip's
 *   time zone. For night rules each date names the night that *starts* on it.
 * - `booking`: one booking.
 * - `instant`: one moment. `at` is a UTC ISO-8601 instant with milliseconds
 *   (`2027-04-01T11:50:00.000Z`) and `ianaZone` is the zone of the place where
 *   it happens, so a client can show the local time there.
 *
 * Violations are ordered by anchor time: a `date` or `date-range` counts from
 * the start of its first local date in the trip's zone, a `booking` from its
 * start, an `instant` from `at`; a violation with no anchor comes last.
 */
export type ViolationAnchor =
  | { kind: "date"; date: string }
  | { kind: "date-range"; from: string; to: string }
  | { kind: "booking"; bookingId: string }
  | { kind: "instant"; at: string; ianaZone: string };

export type Violation = {
  /**
   * Stable rule identifier, `<family letter>.<UPPER_SNAKE_NAME>`. Never
   * contains a date, an id or any per-trip value, so clients can key on it.
   */
  ruleId: string;
  severity: ViolationSeverity;
  message: string;
  affectedTravelers: string[];
  relatedBookingIds: string[];
  suggestion?: string;
  /** Present when the violation is tied to a date, a date range or a booking. */
  anchor?: ViolationAnchor;
};
