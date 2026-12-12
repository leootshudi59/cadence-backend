import { describe, expect, it } from "vitest";
import type { EvaluationBooking, TripContext } from "../context";
import {
  accepted,
  activity,
  buildContext,
  buildTrip,
  lodging,
  PARIS,
  TOKYO,
  transport,
} from "../testing/context-builder";
import {
  MISSING_RETURN_RULE_ID,
  missingReturnRule,
} from "./missing-return.rule";

function evaluate(overrides: Partial<TripContext> = {}) {
  return missingReturnRule.evaluate(buildContext(overrides));
}

const outbound = transport("out", "flight", [
  [
    ["2027-03-10T22:30", PARIS],
    ["2027-03-11T17:30", TOKYO],
  ],
]);

const back = transport("back", "flight", [
  [
    ["2027-03-17T12:00", TOKYO],
    ["2027-03-17T18:00", PARIS],
  ],
]);

describe("A.MISSING_RETURN", () => {
  it("is registered under family A with a stable id", () => {
    expect(missingReturnRule.id).toBe("A.MISSING_RETURN");
    expect(missingReturnRule.id).toBe(MISSING_RETURN_RULE_ID);
    expect(missingReturnRule.family).toBe("A");
  });

  it("flags a trip that has a way in but no way back, and explains it", () => {
    expect(evaluate({ bookings: [outbound] })).toEqual([
      {
        ruleId: "A.MISSING_RETURN",
        severity: "warning",
        message:
          "Transport is booked for this trip, but none of it leaves Asia/Tokyo: no return journey from Tokyo was found.",
        affectedTravelers: ["traveler-1"],
        relatedBookingIds: ["out"],
        suggestion: "Add the transport that brings the group back from Tokyo.",
        anchor: { kind: "date", date: "2027-03-17" },
      },
    ]);
  });

  it("flags a trip whose only transport goes somewhere else", () => {
    const hop = transport("hop", "flight", [
      [
        ["2027-03-10T08:00", PARIS],
        ["2027-03-10T09:00", "Europe/London"],
      ],
    ]);

    expect(evaluate({ bookings: [hop] })).toHaveLength(1);
  });

  it("anchors on the trip's last local date", () => {
    const violations = evaluate({
      trip: buildTrip({ startDate: "2027-04-02", endDate: "2027-04-09" }),
      bookings: [outbound],
    });

    expect(violations[0]?.anchor).toEqual({
      kind: "date",
      date: "2027-04-09",
    });
  });

  it("flags a ferry trip that has only the outward crossing", () => {
    const ferry = transport("ferry-out", "ferry", [
      [
        ["2027-03-10T08:00", "Asia/Seoul"],
        ["2027-03-10T18:00", TOKYO],
      ],
    ]);

    expect(evaluate({ bookings: [ferry] })).toHaveLength(1);
  });

  describe("no violation", () => {
    it("when a flight leaves the trip's zone", () => {
      expect(evaluate({ bookings: [back] })).toEqual([]);
    });

    it("when both ways are booked", () => {
      expect(evaluate({ bookings: [outbound, back] })).toEqual([]);
    });

    it("when a single round-trip booking holds both legs", () => {
      const roundTrip = transport("round-trip", "flight", [
        [
          ["2027-03-10T22:30", PARIS],
          ["2027-03-11T17:30", TOKYO],
        ],
        [
          ["2027-03-17T12:00", TOKYO],
          ["2027-03-17T18:00", PARIS],
        ],
      ]);

      expect(evaluate({ bookings: [roundTrip] })).toEqual([]);
    });

    it("for an empty trip", () => {
      expect(evaluate({ bookings: [] })).toEqual([]);
    });

    it("when no transport is booked at all — data too thin to judge", () => {
      const bookings: EvaluationBooking[] = [
        lodging(
          "hotel",
          ["2027-03-10T15:00", TOKYO],
          ["2027-03-17T10:00", TOKYO],
        ),
        activity("tour", ["2027-03-12T10:00", TOKYO]),
      ];

      expect(evaluate({ bookings })).toEqual([]);
    });

    it("when the only transport is cancelled — nothing left to judge", () => {
      expect(
        evaluate({ bookings: [{ ...outbound, status: "cancelled" }] }),
      ).toEqual([]);
    });

    it("when an in-zone leg on the last day could be the way out", () => {
      const train = transport("train", "train", [
        [
          ["2027-03-17T07:00", TOKYO],
          ["2027-03-17T09:00", TOKYO],
        ],
      ]);

      expect(evaluate({ bookings: [outbound, train] })).toEqual([]);
    });

    it("when a leg departing near the last day has no recorded arrival", () => {
      const open = transport("open", "train", [
        [["2027-03-16T20:00", TOKYO], null],
      ]);

      expect(evaluate({ bookings: [outbound, open] })).toEqual([]);
    });

    it("when a flight's legs are unknown, so it might be the way out", () => {
      const opaque = transport(
        "opaque",
        "flight",
        [
          [
            ["2027-03-17T10:00", TOKYO],
            ["2027-03-17T18:00", PARIS],
          ],
        ],
        { legs: [] },
      );

      expect(evaluate({ bookings: [outbound, opaque] })).toEqual([]);
    });

    it.each(["past", "cancelled"] as const)(
      "does not evaluate a %s trip",
      (status) => {
        expect(
          evaluate({ trip: buildTrip({ status }), bookings: [outbound] }),
        ).toEqual([]);
      },
    );
  });

  it.each(["draft", "planned", "ongoing"] as const)(
    "evaluates a %s trip",
    (status) => {
      expect(
        evaluate({ trip: buildTrip({ status }), bookings: [outbound] }),
      ).toHaveLength(1);
    },
  );

  it("reports a draft trip exactly like a planned one", () => {
    expect(
      evaluate({ trip: buildTrip({ status: "draft" }), bookings: [outbound] }),
    ).toEqual(
      evaluate({
        trip: buildTrip({ status: "planned" }),
        bookings: [outbound],
      }),
    );
  });

  it("still flags a mid-trip internal hop as no way out", () => {
    const hop = transport("hop", "train", [
      [
        ["2027-03-13T08:00", TOKYO],
        ["2027-03-13T10:00", TOKYO],
      ],
    ]);

    expect(evaluate({ bookings: [outbound, hop] })).toHaveLength(1);
  });

  it("ignores a cancelled way out and lists only live bookings", () => {
    const violations = evaluate({
      bookings: [outbound, { ...back, status: "cancelled" }],
    });

    expect(violations).toHaveLength(1);
    expect(violations[0]?.relatedBookingIds).toEqual(["out"]);
  });

  it("lists accepted participants only", () => {
    const violations = evaluate({
      bookings: [outbound],
      participants: [
        accepted("traveler-b"),
        accepted("traveler-a"),
        { travelerId: "traveler-declined", inviteStatus: "declined" },
      ],
    });

    expect(violations[0]?.affectedTravelers).toEqual([
      "traveler-a",
      "traveler-b",
    ]);
  });

  it("is deterministic and independent of booking order", () => {
    const bookings = [
      outbound,
      transport("hop", "train", [
        [
          ["2027-03-13T08:00", TOKYO],
          ["2027-03-13T10:00", TOKYO],
        ],
      ]),
    ];

    expect(evaluate({ bookings })).toEqual(evaluate({ bookings }));
    expect(evaluate({ bookings: [...bookings].reverse() })).toEqual(
      evaluate({ bookings }),
    );
  });
});
