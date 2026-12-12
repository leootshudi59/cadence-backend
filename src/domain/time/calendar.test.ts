import { describe, expect, it } from "vitest";
import {
  fromDayNumber,
  localDateOf,
  startOfLocalDateUtcIso,
  toDayNumber,
  utcIsoOf,
  utcOffsetMinutesAtStartOfDate,
  zoneOf,
} from "./calendar";
import { createInstant } from "./instant";

describe("localDateOf", () => {
  it("reads the calendar date in the instant's own zone, not in UTC", () => {
    // 2027-03-11T23:00Z is already the 12th in Tokyo and still the 11th in UTC.
    const instant = createInstant({
      local: "2027-03-12T08:00",
      ianaZone: "Asia/Tokyo",
    });

    expect(localDateOf(instant)).toBe("2027-03-12");
    expect(localDateOf(instant.toUTC())).toBe("2027-03-11");
  });
});

describe("day numbers", () => {
  it("round-trips a date", () => {
    expect(fromDayNumber(toDayNumber("2027-03-28"))).toBe("2027-03-28");
  });

  it("moves exactly one date per day across a clock change", () => {
    expect(fromDayNumber(toDayNumber("2027-03-27") + 1)).toBe("2027-03-28");
    expect(fromDayNumber(toDayNumber("2027-03-28") + 1)).toBe("2027-03-29");
    expect(fromDayNumber(toDayNumber("2027-10-31") + 1)).toBe("2027-11-01");
  });

  it("numbers consecutive dates consecutively across a year end and a leap day", () => {
    expect(toDayNumber("2028-01-01") - toDayNumber("2027-12-31")).toBe(1);
    expect(toDayNumber("2028-03-01") - toDayNumber("2028-02-28")).toBe(2);
  });

  it("rejects an invalid date and an unrepresentable day", () => {
    expect(() => toDayNumber("2027-02-30")).toThrow(/Invalid calendar date/);
    expect(() => fromDayNumber(Number.POSITIVE_INFINITY)).toThrow(
      /Invalid day number/,
    );
  });
});

describe("utcIsoOf", () => {
  it("serializes in UTC with milliseconds, whatever the instant's zone", () => {
    const instant = createInstant({
      local: "2027-04-01T14:50",
      ianaZone: "Europe/Helsinki",
    });

    expect(utcIsoOf(instant)).toBe("2027-04-01T11:50:00.000Z");
  });

  it("sorts as text in chronological order", () => {
    const earlier = createInstant({
      local: "2027-04-01T09:05",
      ianaZone: "UTC",
    });
    const later = createInstant({ local: "2027-04-01T10:00", ianaZone: "UTC" });

    expect(utcIsoOf(earlier) < utcIsoOf(later)).toBe(true);
  });
});

describe("startOfLocalDateUtcIso", () => {
  it("is the UTC instant at which the local date begins", () => {
    expect(startOfLocalDateUtcIso("2027-03-12", "Asia/Tokyo")).toBe(
      "2027-03-11T15:00:00.000Z",
    );
    expect(startOfLocalDateUtcIso("2027-03-12", "America/New_York")).toBe(
      "2027-03-12T05:00:00.000Z",
    );
  });

  it("follows the offset in force that day, either side of a clock change", () => {
    expect(startOfLocalDateUtcIso("2027-03-27", "Europe/Paris")).toBe(
      "2027-03-26T23:00:00.000Z",
    );
    expect(startOfLocalDateUtcIso("2027-03-29", "Europe/Paris")).toBe(
      "2027-03-28T22:00:00.000Z",
    );
  });

  it("rejects an invalid date or zone", () => {
    expect(() => startOfLocalDateUtcIso("2027-13-01", "Asia/Tokyo")).toThrow(
      /Invalid local date/,
    );
    expect(() => startOfLocalDateUtcIso("2027-03-12", "Mars/Olympus")).toThrow(
      /Invalid local date/,
    );
  });
});

describe("utcOffsetMinutesAtStartOfDate", () => {
  it("is the offset in minutes, signed", () => {
    expect(utcOffsetMinutesAtStartOfDate("2027-03-12", "Asia/Tokyo")).toBe(540);
    expect(
      utcOffsetMinutesAtStartOfDate("2027-03-12", "America/New_York"),
    ).toBe(-300);
    expect(utcOffsetMinutesAtStartOfDate("2027-03-12", "Asia/Kolkata")).toBe(
      330,
    );
  });

  it("differs between two consecutive dates exactly when the clocks change in between", () => {
    const offsets = ["2027-03-27", "2027-03-28", "2027-03-29"].map((date) =>
      utcOffsetMinutesAtStartOfDate(date, "Europe/Paris"),
    );

    expect(offsets).toEqual([60, 60, 120]);
  });

  it("rejects an invalid zone", () => {
    expect(() =>
      utcOffsetMinutesAtStartOfDate("2027-03-12", "Mars/Olympus"),
    ).toThrow(/Invalid local date/);
  });
});

describe("zoneOf", () => {
  it("returns the instant's IANA zone", () => {
    expect(
      zoneOf(
        createInstant({ local: "2027-03-12T08:00", ianaZone: "Asia/Tokyo" }),
      ),
    ).toBe("Asia/Tokyo");
  });
});
