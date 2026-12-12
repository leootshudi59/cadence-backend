import { describe, expect, it } from "vitest";
import type { TripContext } from "../context";
import {
  accepted,
  activity,
  buildContext,
  buildTrip,
  lodging,
  LONDON,
  PARIS,
  TOKYO,
  transport,
} from "../testing/context-builder";
import {
  TIMEZONE_SHIFT_RULE_ID,
  timezoneShiftDuringTripRule,
} from "./timezone-shift-during-trip.rule";

function evaluate(overrides: Partial<TripContext> = {}) {
  return timezoneShiftDuringTripRule.evaluate(buildContext(overrides));
}

/** A trip in a zone with one stay covering all of it, so the rule has data. */
function tripIn(
  zone: string,
  startDate: string,
  endDate: string,
): Partial<TripContext> {
  return {
    trip: buildTrip({
      ianaZone: zone,
      destinationCity: "Somewhere",
      startDate,
      endDate,
    }),
    bookings: [
      lodging("stay", [`${startDate}T15:00`, zone], [`${endDate}T10:00`, zone]),
    ],
  };
}

describe("B.TIMEZONE_SHIFT_DURING_TRIP", () => {
  it("is registered under family B with a stable id", () => {
    expect(timezoneShiftDuringTripRule.id).toBe("B.TIMEZONE_SHIFT_DURING_TRIP");
    expect(timezoneShiftDuringTripRule.id).toBe(TIMEZONE_SHIFT_RULE_ID);
    expect(timezoneShiftDuringTripRule.family).toBe("B");
  });

  it("reports the spring-forward day as information, anchored to its local date", () => {
    expect(evaluate(tripIn(PARIS, "2027-03-26", "2027-03-30"))).toEqual([
      {
        ruleId: "B.TIMEZONE_SHIFT_DURING_TRIP",
        severity: "info",
        message:
          "Clocks in Europe/Paris change on 2027-03-28: the UTC offset goes from +01:00 to +02:00, so that day lasts 23 hours.",
        affectedTravelers: ["traveler-1"],
        relatedBookingIds: ["stay"],
        suggestion:
          "Check durations, alarms and plans that run across the change.",
        anchor: { kind: "date", date: "2027-03-28" },
      },
    ]);
  });

  it("reports the fall-back day: a 25-hour day", () => {
    const [violation] = evaluate(tripIn(PARIS, "2027-10-29", "2027-11-02"));

    expect(violation?.message).toBe(
      "Clocks in Europe/Paris change on 2027-10-31: the UTC offset goes from +02:00 to +01:00, so that day lasts 25 hours.",
    );
    expect(violation?.anchor).toEqual({ kind: "date", date: "2027-10-31" });
  });

  it("handles a negative offset (North America)", () => {
    const [violation] = evaluate(
      tripIn("America/New_York", "2027-03-12", "2027-03-16"),
    );

    expect(violation?.message).toBe(
      "Clocks in America/New_York change on 2027-03-14: the UTC offset goes from -05:00 to -04:00, so that day lasts 23 hours.",
    );
  });

  it("handles the southern hemisphere, where the dates are reversed", () => {
    const spring = evaluate(
      tripIn("Australia/Sydney", "2027-10-01", "2027-10-06"),
    );
    const autumn = evaluate(
      tripIn("Australia/Sydney", "2027-04-02", "2027-04-06"),
    );

    expect(spring[0]?.message).toContain("2027-10-03");
    expect(spring[0]?.message).toContain("from +10:00 to +11:00");
    expect(autumn[0]?.message).toContain("2027-04-04");
    expect(autumn[0]?.message).toContain("from +11:00 to +10:00");
    expect(autumn[0]?.message).toContain("25 hours");
  });

  it("handles a half-hour shift", () => {
    const [violation] = evaluate(
      tripIn("Australia/Lord_Howe", "2027-10-01", "2027-10-06"),
    );

    expect(violation?.message).toBe(
      "Clocks in Australia/Lord_Howe change on 2027-10-03: the UTC offset goes from +10:30 to +11:00, so that day lasts 23.5 hours.",
    );
  });

  it("reports nothing in a zone without daylight saving", () => {
    expect(evaluate(tripIn(TOKYO, "2027-03-01", "2027-11-30"))).toEqual([]);
  });

  describe("the trip's first and last date are inclusive", () => {
    it.each([
      ["starts on the change day", "2027-03-28", "2027-03-30", 1],
      ["ends on the change day", "2027-03-25", "2027-03-28", 1],
      ["is only the change day", "2027-03-28", "2027-03-28", 1],
      ["ends the day before", "2027-03-25", "2027-03-27", 0],
      ["starts the day after", "2027-03-29", "2027-04-02", 0],
    ])("a trip that %s", (_label, start, end, expected) => {
      expect(evaluate(tripIn(PARIS, start, end))).toHaveLength(expected);
    });

    it("reports both changes of a trip that spans spring and autumn", () => {
      const violations = evaluate(tripIn(PARIS, "2027-03-01", "2027-11-30"));

      expect(violations.map((violation) => violation.anchor)).toEqual([
        { kind: "date", date: "2027-03-28" },
        { kind: "date", date: "2027-10-31" },
      ]);
    });

    it("scans only the first 366 days of a mistyped, enormous trip", () => {
      const violations = evaluate(tripIn(PARIS, "2027-01-01", "2999-12-31"));

      expect(violations.map((violation) => violation.anchor)).toEqual([
        { kind: "date", date: "2027-03-28" },
        { kind: "date", date: "2027-10-31" },
      ]);
    });

    it("reports nothing when the trip ends before it starts", () => {
      expect(evaluate(tripIn(PARIS, "2027-03-30", "2027-03-26"))).toEqual([]);
    });
  });

  describe("which zones count", () => {
    it("reports the trip's own zone even when no booking is there that day", () => {
      const ctx = {
        trip: buildTrip({
          ianaZone: PARIS,
          destinationCity: "Paris",
          startDate: "2027-03-26",
          endDate: "2027-03-30",
        }),
        bookings: [activity("tour", ["2027-03-26T10:00", PARIS])],
      };

      const [violation] = evaluate(ctx);

      expect(violation?.anchor).toEqual({ kind: "date", date: "2027-03-28" });
      expect(violation?.relatedBookingIds).toEqual([]);
    });

    it("reports another zone the group is booked in on the change day, with that zone's own date", () => {
      const ctx: Partial<TripContext> = {
        trip: buildTrip({ startDate: "2027-03-24", endDate: "2027-04-01" }),
        bookings: [
          lodging(
            "paris-hotel",
            ["2027-03-27T15:00", PARIS],
            ["2027-03-30T10:00", PARIS],
          ),
        ],
      };

      const violations = evaluate(ctx);

      expect(violations).toHaveLength(1);
      expect(violations[0]?.message).toContain("Clocks in Europe/Paris");
      expect(violations[0]?.anchor).toEqual({
        kind: "date",
        date: "2027-03-28",
      });
      expect(violations[0]?.relatedBookingIds).toEqual(["paris-hotel"]);
    });

    it("ignores another zone when the group is booked there only on other days", () => {
      const ctx: Partial<TripContext> = {
        trip: buildTrip({ startDate: "2027-03-20", endDate: "2027-04-01" }),
        bookings: [
          lodging(
            "paris-hotel",
            ["2027-03-21T15:00", PARIS],
            ["2027-03-26T10:00", PARIS],
          ),
        ],
      };

      expect(evaluate(ctx)).toEqual([]);
    });

    it("ignores a zone that is only flown through", () => {
      const ctx: Partial<TripContext> = {
        trip: buildTrip({ startDate: "2027-03-24", endDate: "2027-04-01" }),
        bookings: [
          transport("flight", "flight", [
            [
              ["2027-03-28T08:00", TOKYO],
              ["2027-03-28T09:00", PARIS],
            ],
            [
              ["2027-03-28T11:00", PARIS],
              ["2027-03-29T06:00", TOKYO],
            ],
          ]),
        ],
      };

      expect(evaluate(ctx)).toEqual([]);
    });

    it("reports two zones that change on the same day, ordered by zone", () => {
      const ctx: Partial<TripContext> = {
        trip: buildTrip({
          ianaZone: PARIS,
          destinationCity: "Paris",
          startDate: "2027-03-26",
          endDate: "2027-03-30",
        }),
        bookings: [
          lodging(
            "paris-hotel",
            ["2027-03-26T15:00", PARIS],
            ["2027-03-28T10:00", PARIS],
          ),
          lodging(
            "london-hotel",
            ["2027-03-28T15:00", LONDON],
            ["2027-03-30T10:00", LONDON],
          ),
        ],
      };

      const violations = evaluate(ctx);

      expect(violations).toHaveLength(2);
      expect(violations[0]?.message).toContain("Clocks in Europe/London");
      expect(violations[1]?.message).toContain("Clocks in Europe/Paris");
    });

    it("lists the bookings with something happening in that zone that day, sorted, cancelled excluded", () => {
      const ctx: Partial<TripContext> = {
        trip: buildTrip({
          ianaZone: PARIS,
          destinationCity: "Paris",
          startDate: "2027-03-26",
          endDate: "2027-03-30",
        }),
        bookings: [
          activity("z-tour", ["2027-03-28T10:00", PARIS]),
          activity("a-lunch", ["2027-03-28T12:00", PARIS]),
          activity("day-before", ["2027-03-27T10:00", PARIS]),
          activity("cancelled", ["2027-03-28T10:00", PARIS], {
            status: "cancelled",
          }),
          transport("train-in", "train", [
            [
              ["2027-03-28T05:00", "Europe/Brussels"],
              ["2027-03-28T07:00", PARIS],
            ],
          ]),
          lodging(
            "hotel",
            ["2027-03-26T15:00", PARIS],
            ["2027-03-30T10:00", PARIS],
          ),
        ],
      };

      expect(evaluate(ctx)[0]?.relatedBookingIds).toEqual([
        "a-lunch",
        "hotel",
        "train-in",
        "z-tour",
      ]);
    });
  });

  describe("trips that are not evaluated", () => {
    it("is silent for a trip with no booking, and for one whose bookings are all cancelled", () => {
      const base = tripIn(PARIS, "2027-03-26", "2027-03-30");

      expect(evaluate({ ...base, bookings: [] })).toEqual([]);
      expect(
        evaluate({
          ...base,
          bookings: (base.bookings ?? []).map((booking) => ({
            ...booking,
            status: "cancelled" as const,
          })),
        }),
      ).toEqual([]);
    });

    it.each(["past", "cancelled"] as const)(
      "does not evaluate a %s trip",
      (status) => {
        const base = tripIn(PARIS, "2027-03-26", "2027-03-30");

        expect(evaluate({ ...base, trip: { ...base.trip!, status } })).toEqual(
          [],
        );
      },
    );

    it.each(["draft", "planned", "ongoing"] as const)(
      "evaluates a %s trip",
      (status) => {
        const base = tripIn(PARIS, "2027-03-26", "2027-03-30");

        expect(
          evaluate({ ...base, trip: { ...base.trip!, status } }),
        ).toHaveLength(1);
      },
    );
  });

  it("lists accepted participants only", () => {
    const [violation] = evaluate({
      ...tripIn(PARIS, "2027-03-26", "2027-03-30"),
      participants: [
        accepted("traveler-b"),
        accepted("traveler-a"),
        { travelerId: "traveler-pending", inviteStatus: "pending" },
      ],
    });

    expect(violation?.affectedTravelers).toEqual(["traveler-a", "traveler-b"]);
  });

  it("is deterministic and independent of booking order", () => {
    const base = tripIn(PARIS, "2027-03-01", "2027-11-30");
    const bookings = [
      ...(base.bookings ?? []),
      activity("tour", ["2027-03-28T10:00", PARIS]),
      activity("tour-2", ["2027-10-31T10:00", PARIS]),
    ];

    expect(evaluate({ ...base, bookings })).toEqual(
      evaluate({ ...base, bookings }),
    );
    expect(evaluate({ ...base, bookings: [...bookings].reverse() })).toEqual(
      evaluate({ ...base, bookings }),
    );
  });
});
