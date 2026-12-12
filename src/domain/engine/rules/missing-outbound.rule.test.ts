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
  MISSING_OUTBOUND_RULE_ID,
  missingOutboundRule,
} from "./missing-outbound.rule";

function evaluate(overrides: Partial<TripContext> = {}) {
  return missingOutboundRule.evaluate(buildContext(overrides));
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

describe("A.MISSING_OUTBOUND", () => {
  it("is registered under family A with a stable id", () => {
    expect(missingOutboundRule.id).toBe("A.MISSING_OUTBOUND");
    expect(missingOutboundRule.id).toBe(MISSING_OUTBOUND_RULE_ID);
    expect(missingOutboundRule.family).toBe("A");
  });

  it("flags a trip that has a way back but no way in, and explains it", () => {
    expect(evaluate({ bookings: [back] })).toEqual([
      {
        ruleId: "A.MISSING_OUTBOUND",
        severity: "warning",
        message:
          "Transport is booked for this trip, but none of it arrives in Asia/Tokyo: no outbound journey to Tokyo was found.",
        affectedTravelers: ["traveler-1"],
        relatedBookingIds: ["back"],
        suggestion: "Add the transport that takes the group to Tokyo.",
        anchor: { kind: "date", date: "2027-03-10" },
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

  it("anchors on the trip's first local date", () => {
    const violations = evaluate({
      trip: buildTrip({ startDate: "2027-04-02", endDate: "2027-04-09" }),
      bookings: [back],
    });

    expect(violations[0]?.anchor).toEqual({
      kind: "date",
      date: "2027-04-02",
    });
  });

  describe("no violation", () => {
    it("when a flight arrives in the trip's zone", () => {
      expect(evaluate({ bookings: [outbound] })).toEqual([]);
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
        evaluate({ bookings: [{ ...back, status: "cancelled" }] }),
      ).toEqual([]);
    });

    it("when an in-zone leg on the first day could be the way in", () => {
      const train = transport("train", "train", [
        [
          ["2027-03-10T07:00", TOKYO],
          ["2027-03-10T09:00", TOKYO],
        ],
      ]);

      expect(evaluate({ bookings: [back, train] })).toEqual([]);
    });

    it("when a flight's legs are unknown, so it might be the way in", () => {
      const opaque = transport(
        "opaque",
        "flight",
        [
          [
            ["2027-03-10T10:00", PARIS],
            ["2027-03-11T10:00", TOKYO],
          ],
        ],
        { legs: [] },
      );

      expect(evaluate({ bookings: [back, opaque] })).toEqual([]);
    });

    it.each(["past", "cancelled"] as const)(
      "does not evaluate a %s trip",
      (status) => {
        expect(
          evaluate({ trip: buildTrip({ status }), bookings: [back] }),
        ).toEqual([]);
      },
    );
  });

  it.each(["draft", "planned", "ongoing"] as const)(
    "evaluates a %s trip",
    (status) => {
      expect(
        evaluate({ trip: buildTrip({ status }), bookings: [back] }),
      ).toHaveLength(1);
    },
  );

  it("reports a draft trip exactly like a planned one", () => {
    expect(
      evaluate({ trip: buildTrip({ status: "draft" }), bookings: [back] }),
    ).toEqual(
      evaluate({ trip: buildTrip({ status: "planned" }), bookings: [back] }),
    );
  });

  it("ignores a cancelled way in and lists only live bookings", () => {
    const violations = evaluate({
      bookings: [{ ...outbound, status: "cancelled" }, back],
    });

    expect(violations).toHaveLength(1);
    expect(violations[0]?.relatedBookingIds).toEqual(["back"]);
  });

  it("lists accepted participants only", () => {
    const violations = evaluate({
      bookings: [back],
      participants: [
        accepted("traveler-b"),
        accepted("traveler-a"),
        { travelerId: "traveler-pending", inviteStatus: "pending" },
      ],
    });

    expect(violations[0]?.affectedTravelers).toEqual([
      "traveler-a",
      "traveler-b",
    ]);
  });

  it("is deterministic and independent of booking order", () => {
    const bookings = [
      back,
      transport("train", "train", [[["2027-03-13T08:00", TOKYO], null]]),
    ];

    expect(evaluate({ bookings })).toEqual(evaluate({ bookings }));
    expect(evaluate({ bookings: [...bookings].reverse() })).toEqual(
      evaluate({ bookings }),
    );
  });
});
