import { DateTime } from "luxon";
import type { Instant } from "./instant";

const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * Returns the local calendar date (`YYYY-MM-DD`) of an instant, read in the
 * instant's own time zone — never in UTC and never in the server's zone.
 *
 * @param instant Instant whose zone defines the calendar day.
 * @throws Error When the instant is invalid and has no calendar date.
 */
export function localDateOf(instant: Instant): string {
  const date = instant.toISODate();

  if (date === null) {
    throw new Error("Invalid instant has no calendar date");
  }

  return date;
}

/**
 * Converts a calendar date to a whole day number (days since 1970-01-01).
 *
 * The arithmetic runs on UTC midnights, so it is immune to daylight-saving
 * transitions: adding 1 always moves to the next calendar date, even on a
 * 23- or 25-hour local day.
 *
 * @param isoDate Calendar date in `YYYY-MM-DD` form.
 * @throws Error When the value is not a valid calendar date.
 */
export function toDayNumber(isoDate: string): number {
  const parsed = DateTime.fromISO(isoDate, { zone: "UTC" });

  if (!parsed.isValid) {
    throw new Error(
      `Invalid calendar date "${isoDate}": ${parsed.invalidExplanation ?? "invalid date"}`,
    );
  }

  return Math.round(parsed.startOf("day").toMillis() / MILLISECONDS_PER_DAY);
}

/**
 * Converts a whole day number back to its calendar date (`YYYY-MM-DD`).
 *
 * @param dayNumber Days since 1970-01-01, as produced by {@link toDayNumber}.
 * @throws Error When the day number is not a finite, representable day.
 */
export function fromDayNumber(dayNumber: number): string {
  const date = DateTime.fromMillis(dayNumber * MILLISECONDS_PER_DAY, {
    zone: "UTC",
  }).toISODate();

  if (date === null) {
    throw new Error(`Invalid day number ${String(dayNumber)}`);
  }

  return date;
}

/**
 * Serializes an instant as a UTC ISO-8601 string with milliseconds
 * (`2027-04-01T11:50:00.000Z`). The fixed width makes plain string comparison
 * chronological, which is how violations are ordered.
 *
 * @throws Error When the instant is invalid.
 */
export function utcIsoOf(instant: Instant): string {
  const iso = instant.toUTC().toISO();

  if (iso === null) {
    throw new Error("Invalid instant has no ISO representation");
  }

  return iso;
}

/**
 * The UTC instant at which a local calendar date begins in a zone, as in
 * {@link utcIsoOf}. Where a zone skips midnight, the first valid local time of
 * that date is used.
 *
 * @param isoDate Calendar date in `YYYY-MM-DD` form.
 * @param ianaZone IANA zone in which the date is read.
 * @throws Error When the date or the zone is invalid.
 */
export function startOfLocalDateUtcIso(
  isoDate: string,
  ianaZone: string,
): string {
  const start = DateTime.fromISO(isoDate, { zone: ianaZone }).startOf("day");

  if (!start.isValid) {
    throw new Error(
      `Invalid local date "${isoDate}" in zone "${ianaZone}": ${start.invalidExplanation ?? "invalid date"}`,
    );
  }

  return utcIsoOf(start);
}

/**
 * The UTC offset, in minutes, in force at the start of a local calendar date
 * in a zone. Comparing it for two consecutive dates shows whether the zone's
 * clocks changed during the first of them.
 *
 * @throws Error When the date or the zone is invalid.
 */
export function utcOffsetMinutesAtStartOfDate(
  isoDate: string,
  ianaZone: string,
): number {
  const start = DateTime.fromISO(isoDate, { zone: ianaZone }).startOf("day");

  if (!start.isValid) {
    throw new Error(
      `Invalid local date "${isoDate}" in zone "${ianaZone}": ${start.invalidExplanation ?? "invalid date"}`,
    );
  }

  return start.offset;
}

/**
 * The IANA zone an instant is read in (`Asia/Tokyo`).
 *
 * @throws Error When the instant is invalid and has no zone.
 */
export function zoneOf(instant: Instant): string {
  const zone = instant.zoneName;

  if (zone === null) {
    throw new Error("Invalid instant has no time zone");
  }

  return zone;
}
