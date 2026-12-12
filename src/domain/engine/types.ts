/** The three severities of PRODUCT.md's Violation type, most severe first. */
export type ViolationSeverity = "blocking" | "warning" | "info";

/**
 * Where a violation sits on the trip, so a client can place it without
 * parsing the message.
 *
 * - `date`: one local calendar date in the trip's time zone (`YYYY-MM-DD`).
 * - `date-range`: an inclusive range of local calendar dates in the trip's
 *   time zone. For night rules each date names the night that *starts* on it.
 * - `booking`: one booking.
 */
export type ViolationAnchor =
  | { kind: "date"; date: string }
  | { kind: "date-range"; from: string; to: string }
  | { kind: "booking"; bookingId: string };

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
