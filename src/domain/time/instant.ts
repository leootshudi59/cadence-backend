import { DateTime } from "luxon";
import type { StoredDate } from "./storage";

export type Instant = DateTime;

/**
 * Wraps a stored UTC instant as an Instant read in the given IANA zone.
 *
 * The moment in time is unchanged; only the zone used to read its local
 * calendar date and wall-clock time differs.
 *
 * @param value Stored instant (a UTC timestamp from the database).
 * @param ianaZone IANA zone in which the instant is read, e.g. "Asia/Tokyo".
 * @throws Error When the stored value or the zone is invalid.
 */
export function instantFromStoredDate(
  value: StoredDate,
  ianaZone: string,
): Instant {
  const instant = DateTime.fromJSDate(value, { zone: ianaZone });
  if (!instant.isValid) {
    throw new Error(
      `Invalid stored instant in zone "${ianaZone}": ${instant.invalidExplanation}`,
    );
  }
  return instant;
}

export function createInstant(input: {
  local: string;
  ianaZone: string;
}): Instant {
  const instant = DateTime.fromISO(input.local, { zone: input.ianaZone });
  if (!instant.isValid) {
    throw new Error(
      `Invalid instant "${input.local}" in zone "${input.ianaZone}": ${instant.invalidExplanation}`,
    );
  }
  return instant;
}

export function now(ianaZone: string): Instant {
  const instant = DateTime.now().setZone(ianaZone);
  if (!instant.isValid) {
    throw new Error(
      `Invalid zone "${ianaZone}": ${instant.invalidExplanation}`,
    );
  }
  return instant;
}
