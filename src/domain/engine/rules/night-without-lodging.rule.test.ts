import { describe, expect, it } from "vitest";
import type { TripContext } from "../context";
import {
  accepted,
  activity,
  buildContext,
  buildTrip,
  coveredTokyoBookings,
  lodging,
  PARIS,
  TOKYO,
  transport,
} from "../testing/context-builder";
import {
  NIGHT_WITHOUT_LODGING_RULE_ID,
  nightWithoutLodgingRule,
} from "./night-without-lodging.rule";

function evaluate(overrides: Partial<TripContext> = {}) {
  return nightWithoutLodgingRule.evaluate(buildContext(overrides));
}

describe("A.NIGHT_WITHOUT_LODGING", () => {
  it("is registered under family A with a stable id", () => {
    expect(nightWithoutLodgingRule.id).toBe("A.NIGHT_WITHOUT_LODGING");
    expect(nightWithoutLodgingRule.id).toBe(NIGHT_WITHOUT_LODGING_RULE_ID);
    expect(nightWithoutLodgingRule.family).toBe("A");
  });

  describe("covered trips (no violation)", () => {
    it("reports nothing when lodging and an overnight flight cover every night", () => {
      expect(evaluate({ bookings: coveredTokyoBookings() })).toEqual([]);
    });

    it("reports nothing for an empty trip: no booking means nothing to verify", () => {
      expect(evaluate({ bookings: [] })).toEqual([]);
    });

    it("reports nothing when every booking is cancelled", () => {
      const bookings = coveredTokyoBookings().map((booking) => ({
        ...booking,
        status: "cancelled" as const,
      }));

      expect(evaluate({ bookings })).toEqual([]);
    });

    it("reports nothing for a one-day trip, which has no night", () => {
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-10" }),
        bookings: [activity("tour", ["2027-03-10T10:00", TOKYO])],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it("reports nothing when the trip ends before it starts", () => {
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-05" }),
        bookings: [activity("tour", ["2027-03-10T10:00", TOKYO])],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it.each(["past", "cancelled"] as const)(
      "does not evaluate a %s trip",
      (status) => {
        const ctx = buildContext({
          trip: buildTrip({ status }),
          bookings: [activity("tour", ["2027-03-12T10:00", TOKYO])],
        });

        expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
      },
    );

    it.each(["draft", "planned", "ongoing"] as const)(
      "evaluates a %s trip",
      (status) => {
        const ctx = buildContext({
          trip: buildTrip({ status }),
          bookings: [activity("tour", ["2027-03-12T10:00", TOKYO])],
        });

        expect(nightWithoutLodgingRule.evaluate(ctx)).toHaveLength(1);
      },
    );

    it("reports a draft trip exactly like a planned one", () => {
      const bookings = [activity("tour", ["2027-03-12T10:00", TOKYO])];

      expect(
        evaluate({ trip: buildTrip({ status: "draft" }), bookings }),
      ).toEqual(evaluate({ trip: buildTrip({ status: "planned" }), bookings }));
    });
  });

  describe("gaps (violations)", () => {
    it("flags one night between two stays and explains it", () => {
      const bookings = coveredTokyoBookings().map((booking) =>
        booking.id === "hotel-a"
          ? lodging(
              "hotel-a",
              ["2027-03-11T18:00", TOKYO],
              ["2027-03-13T11:00", TOKYO],
            )
          : booking,
      );

      expect(evaluate({ bookings })).toEqual([
        {
          ruleId: "A.NIGHT_WITHOUT_LODGING",
          severity: "warning",
          message:
            "No lodging covers the night of 2027-03-13, and no overnight transport spans it.",
          affectedTravelers: ["traveler-1"],
          relatedBookingIds: ["hotel-a", "hotel-b"],
          suggestion:
            "Book accommodation for the night of 2027-03-13, or add the overnight transport that covers it.",
          anchor: {
            kind: "date-range",
            from: "2027-03-13",
            to: "2027-03-13",
          },
        },
      ]);
    });

    it("groups consecutive uncovered nights into one violation per range", () => {
      const bookings = coveredTokyoBookings().filter(
        (booking) => booking.id !== "hotel-b",
      );

      const violations = evaluate({ bookings });

      expect(violations).toHaveLength(1);
      expect(violations[0]).toMatchObject({
        message:
          "No lodging covers the 3 nights from 2027-03-14 to 2027-03-16, and no overnight transport spans them.",
        anchor: { kind: "date-range", from: "2027-03-14", to: "2027-03-16" },
        relatedBookingIds: ["hotel-a"],
      });
    });

    it("reports separate ranges separately", () => {
      const bookings = [
        coveredTokyoBookings()[0]!,
        lodging(
          "hotel-a",
          ["2027-03-11T18:00", TOKYO],
          ["2027-03-12T11:00", TOKYO],
        ),
        lodging(
          "hotel-b",
          ["2027-03-14T15:00", TOKYO],
          ["2027-03-15T10:00", TOKYO],
        ),
      ];

      const violations = evaluate({ bookings });

      expect(violations.map((violation) => violation.anchor)).toEqual([
        { kind: "date-range", from: "2027-03-12", to: "2027-03-13" },
        { kind: "date-range", from: "2027-03-15", to: "2027-03-16" },
      ]);
    });

    it("flags every night when only an activity is booked", () => {
      const violations = evaluate({
        bookings: [activity("tour", ["2027-03-12T10:00", TOKYO])],
      });

      expect(violations).toHaveLength(1);
      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-10",
        to: "2027-03-16",
      });
      expect(violations[0]?.relatedBookingIds).toEqual([]);
    });

    it("does not count a cancelled lodging as cover", () => {
      const bookings = coveredTokyoBookings().map((booking) =>
        booking.id === "hotel-b"
          ? { ...booking, status: "cancelled" as const }
          : booking,
      );

      expect(evaluate({ bookings })[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-14",
        to: "2027-03-16",
      });
    });

    it("counts pending lodging as cover", () => {
      const bookings = coveredTokyoBookings().map((booking) =>
        booking.id === "hotel-b"
          ? { ...booking, status: "pending" as const }
          : booking,
      );

      expect(evaluate({ bookings })).toEqual([]);
    });
  });

  describe("check-in / check-out boundaries", () => {
    const nights = (bookings: ReturnType<typeof coveredTokyoBookings>) =>
      evaluate({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-15" }),
        bookings,
      });

    it("covers the check-in night and not the check-out night", () => {
      // check-in on the 11th, check-out on the 14th: nights 11, 12, 13.
      const violations = nights([
        lodging(
          "hotel",
          ["2027-03-11T15:00", TOKYO],
          ["2027-03-14T11:00", TOKYO],
        ),
      ]);

      expect(violations.map((violation) => violation.anchor)).toEqual([
        { kind: "date-range", from: "2027-03-10", to: "2027-03-10" },
        { kind: "date-range", from: "2027-03-14", to: "2027-03-14" },
      ]);
    });

    it("reads a midnight check-in as the start of that date's night", () => {
      const violations = nights([
        lodging(
          "hotel",
          ["2027-03-12T00:00", TOKYO],
          ["2027-03-15T11:00", TOKYO],
        ),
      ]);

      expect(violations).toHaveLength(1);
      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-10",
        to: "2027-03-11",
      });
    });

    it("reads a midnight check-out as covering up to the previous night", () => {
      // check-out at 00:00 on the 14th: last covered night is the 13th.
      const violations = nights([
        lodging(
          "hotel",
          ["2027-03-10T15:00", TOKYO],
          ["2027-03-14T00:00", TOKYO],
        ),
      ]);

      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-14",
        to: "2027-03-14",
      });
    });

    it("does not cover a night with a 23:59 check-out on the previous date", () => {
      // check-out 23:59 on the 13th: nights 10, 11, 12 only; the 13th is open.
      const violations = nights([
        lodging(
          "hotel",
          ["2027-03-10T15:00", TOKYO],
          ["2027-03-13T23:59", TOKYO],
        ),
      ]);

      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-13",
        to: "2027-03-14",
      });
    });

    it("covers nothing when check-out is on the check-in date (day use)", () => {
      const violations = nights([
        lodging(
          "hotel",
          ["2027-03-12T09:00", TOKYO],
          ["2027-03-12T17:00", TOKYO],
        ),
      ]);

      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-10",
        to: "2027-03-14",
      });
    });

    it("treats a lodging without check-out as open-ended from its check-in", () => {
      const violations = nights([
        lodging("hotel", ["2027-03-12T15:00", TOKYO], null),
      ]);

      expect(violations).toHaveLength(1);
      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-10",
        to: "2027-03-11",
      });
    });
  });

  describe("multi-day cover", () => {
    it("covers every night of a five-night stay", () => {
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-15" }),
        bookings: [
          lodging(
            "hotel",
            ["2027-03-10T15:00", TOKYO],
            ["2027-03-15T10:00", TOKYO],
          ),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it("covers the nights of a multi-day overnight train", () => {
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-15" }),
        bookings: [
          lodging(
            "hotel",
            ["2027-03-10T15:00", TOKYO],
            ["2027-03-12T11:00", TOKYO],
          ),
          transport("sleeper", "train", [
            [
              ["2027-03-12T20:00", TOKYO],
              ["2027-03-14T08:00", TOKYO],
            ],
          ]),
          lodging(
            "hotel-2",
            ["2027-03-14T15:00", TOKYO],
            ["2027-03-15T10:00", TOKYO],
          ),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it.each(["train", "bus", "ferry", "transfer"] as const)(
      "counts an overnight %s as time spent in transit",
      (kind) => {
        const ctx = buildContext({
          trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-12" }),
          bookings: [
            lodging(
              "hotel",
              ["2027-03-10T15:00", TOKYO],
              ["2027-03-11T10:00", TOKYO],
            ),
            transport("overnight", kind, [
              [
                ["2027-03-11T22:00", TOKYO],
                ["2027-03-12T06:00", TOKYO],
              ],
            ]),
          ],
        });

        expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
      },
    );

    it("does not count a same-day leg as covering a night", () => {
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-12" }),
        bookings: [
          lodging(
            "hotel",
            ["2027-03-10T15:00", TOKYO],
            ["2027-03-11T10:00", TOKYO],
          ),
          transport("day-train", "train", [
            [
              ["2027-03-11T09:00", TOKYO],
              ["2027-03-11T17:00", TOKYO],
            ],
          ]),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-11",
        to: "2027-03-11",
      });
    });

    it("does not count a leg with no recorded arrival as cover", () => {
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-12" }),
        bookings: [
          lodging(
            "hotel",
            ["2027-03-10T15:00", TOKYO],
            ["2027-03-11T10:00", TOKYO],
          ),
          transport("open-train", "train", [
            [["2027-03-11T22:00", TOKYO], null],
          ]),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toHaveLength(1);
    });

    it("reads a round-trip flight leg by leg, not as one span from first departure to last arrival", () => {
      const ctx = buildContext({
        bookings: [
          transport("round-trip", "flight", [
            [
              ["2027-03-10T22:30", PARIS],
              ["2027-03-11T17:30", TOKYO],
            ],
            [
              ["2027-03-17T12:00", TOKYO],
              ["2027-03-17T18:00", PARIS],
            ],
          ]),
        ],
      });

      const violations = nightWithoutLodgingRule.evaluate(ctx);

      // Night of the 10th is in the air; nights 11–16 are not covered.
      expect(violations).toHaveLength(1);
      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-11",
        to: "2027-03-16",
      });
    });
  });

  describe("time zones", () => {
    it("reads check-in in the lodging's zone, not in UTC", () => {
      // 2027-03-11T08:00 in Tokyo is 2027-03-10T23:00Z: the UTC date is the
      // 10th but the guest checks in on the 11th, so the 10th stays open.
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-12" }),
        bookings: [
          lodging(
            "hotel",
            ["2027-03-11T08:00", TOKYO],
            ["2027-03-12T10:00", TOKYO],
          ),
        ],
      });

      const violations = nightWithoutLodgingRule.evaluate(ctx);

      expect(violations).toHaveLength(1);
      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-10",
        to: "2027-03-10",
      });
    });

    it("reads check-out in the lodging's zone, not in UTC", () => {
      // 2027-03-12T02:00 in Tokyo is 2027-03-11T17:00Z: the UTC date is the
      // 11th, but the guest leaves on the 12th, so the 11th is covered.
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-12" }),
        bookings: [
          lodging(
            "hotel",
            ["2027-03-10T15:00", TOKYO],
            ["2027-03-12T02:00", TOKYO],
          ),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it("reads a lodging in another zone on that lodging's own calendar", () => {
      // A pre-trip night in Paris: check-in 2027-03-10T20:00 Paris is already
      // 2027-03-11T04:00 in Tokyo, but it is the night of the 10th in Paris.
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-12" }),
        bookings: [
          lodging(
            "paris-hotel",
            ["2027-03-10T20:00", PARIS],
            ["2027-03-11T08:00", PARIS],
          ),
          lodging(
            "tokyo-hotel",
            ["2027-03-11T18:00", TOKYO],
            ["2027-03-12T10:00", TOKYO],
          ),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it("covers the night of an overnight flight that lands in another zone the next day", () => {
      const ctx = buildContext({
        trip: buildTrip({ startDate: "2027-03-10", endDate: "2027-03-12" }),
        bookings: [
          transport("flight", "flight", [
            [
              ["2027-03-10T22:30", PARIS],
              ["2027-03-11T17:30", TOKYO],
            ],
          ]),
          lodging(
            "hotel",
            ["2027-03-11T18:00", TOKYO],
            ["2027-03-12T10:00", TOKYO],
          ),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });
  });

  describe("daylight-saving nights", () => {
    const parisTrip = (startDate: string, endDate: string) =>
      buildTrip({
        ianaZone: PARIS,
        destinationCity: "Paris",
        startDate,
        endDate,
      });

    it("counts the 23-hour spring-forward night like any other night", () => {
      // Europe/Paris springs forward on 2027-03-28.
      const ctx = buildContext({
        trip: parisTrip("2027-03-27", "2027-03-30"),
        bookings: [
          lodging(
            "hotel",
            ["2027-03-27T15:00", PARIS],
            ["2027-03-30T11:00", PARIS],
          ),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it("reports exactly the spring-forward night when it is the only gap", () => {
      const ctx = buildContext({
        trip: parisTrip("2027-03-27", "2027-03-30"),
        bookings: [
          lodging(
            "hotel-a",
            ["2027-03-27T15:00", PARIS],
            ["2027-03-28T03:30", PARIS],
          ),
          lodging(
            "hotel-b",
            ["2027-03-29T15:00", PARIS],
            ["2027-03-30T11:00", PARIS],
          ),
        ],
      });

      const violations = nightWithoutLodgingRule.evaluate(ctx);

      expect(violations).toHaveLength(1);
      expect(violations[0]?.anchor).toEqual({
        kind: "date-range",
        from: "2027-03-28",
        to: "2027-03-28",
      });
    });

    it("covers the night of a train that crosses the spring-forward change", () => {
      const ctx = buildContext({
        trip: parisTrip("2027-03-27", "2027-03-29"),
        bookings: [
          transport("night-train", "train", [
            [
              ["2027-03-27T23:00", PARIS],
              ["2027-03-28T06:00", PARIS],
            ],
          ]),
          lodging(
            "hotel",
            ["2027-03-28T14:00", PARIS],
            ["2027-03-29T10:00", PARIS],
          ),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it("counts the 25-hour fall-back night like any other night", () => {
      // Europe/Paris falls back on 2027-10-31, so 02:30 happens twice that
      // night. A check-out at that ambiguous time still lands on the 31st.
      const ctx = buildContext({
        trip: parisTrip("2027-10-30", "2027-11-01"),
        bookings: [
          lodging(
            "hotel-a",
            ["2027-10-30T15:00", PARIS],
            ["2027-10-31T02:30", PARIS],
          ),
          lodging(
            "hotel-b",
            ["2027-10-31T14:00", PARIS],
            ["2027-11-01T10:00", PARIS],
          ),
        ],
      });

      expect(nightWithoutLodgingRule.evaluate(ctx)).toEqual([]);
    });

    it("does not skip or repeat a date when the trip spans a change", () => {
      const ctx = buildContext({
        trip: parisTrip("2027-03-26", "2027-03-31"),
        bookings: [activity("tour", ["2027-03-28T10:00", PARIS])],
      });

      const violations = nightWithoutLodgingRule.evaluate(ctx);

      expect(violations).toHaveLength(1);
      expect(violations[0]?.message).toBe(
        "No lodging covers the 5 nights from 2027-03-26 to 2027-03-30, and no overnight transport spans them.",
      );
    });
  });

  describe("travelers", () => {
    it("lists accepted participants only, sorted and unique", () => {
      const bookings = coveredTokyoBookings().filter(
        (booking) => booking.id !== "hotel-b",
      );

      const violations = evaluate({
        bookings,
        participants: [
          accepted("traveler-b"),
          { travelerId: "traveler-pending", inviteStatus: "pending" },
          accepted("traveler-a"),
          { travelerId: "traveler-declined", inviteStatus: "declined" },
          accepted("traveler-a"),
        ],
      });

      expect(violations[0]?.affectedTravelers).toEqual([
        "traveler-a",
        "traveler-b",
      ]);
    });

    it("lists no traveler when the trip has no accepted participant", () => {
      const bookings = coveredTokyoBookings().filter(
        (booking) => booking.id !== "hotel-b",
      );

      expect(
        evaluate({ bookings, participants: [] })[0]?.affectedTravelers,
      ).toEqual([]);
    });
  });

  describe("determinism", () => {
    it("returns identical output for identical input", () => {
      const bookings = coveredTokyoBookings().slice(0, 2);

      expect(evaluate({ bookings })).toEqual(evaluate({ bookings }));
    });

    it("does not depend on the order of the bookings", () => {
      const bookings = coveredTokyoBookings().slice(0, 3);

      expect(evaluate({ bookings: [...bookings].reverse() })).toEqual(
        evaluate({ bookings }),
      );
    });
  });
});
