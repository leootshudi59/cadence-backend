import { describe, expect, it, vi } from "vitest";
import { evaluateTrip } from "./evaluate";
import type { RuleDefinition } from "./rules/rule";
import { activity, buildContext, TOKYO } from "./testing/context-builder";
import type { Violation } from "./types";

function violation(overrides: Partial<Violation>): Violation {
  return {
    ruleId: "A.X",
    severity: "blocking",
    message: "m",
    affectedTravelers: [],
    relatedBookingIds: [],
    ...overrides,
  };
}

// Trip zone is Asia/Tokyo. 2027-03-12 starts at 2027-03-11T15:00:00.000Z there;
// booking "b-1" starts 2027-03-12 08:00 Tokyo = 2027-03-11T23:00:00.000Z.
const emitted: Violation[] = [
  // information, the earliest of all: still last
  violation({
    ruleId: "A.EARLY",
    severity: "info",
    message: "info",
    anchor: { kind: "date", date: "2027-03-01" },
  }),
  // a warning, earlier than every blocking one: still after them
  violation({
    ruleId: "A.EARLY",
    severity: "warning",
    message: "warning",
    anchor: { kind: "date", date: "2027-03-02" },
  }),
  // blocking, by anchor time
  violation({
    ruleId: "B.LATE",
    message: "instant, 2027-03-12T10:00Z",
    anchor: {
      kind: "instant",
      at: "2027-03-12T10:00:00.000Z",
      ianaZone: "Asia/Tokyo",
    },
  }),
  violation({
    ruleId: "A.BOOKING",
    message: "booking b-1, 2027-03-11T23:00Z",
    anchor: { kind: "booking", bookingId: "b-1" },
  }),
  violation({
    ruleId: "B.SAME_TIME",
    message: "instant, 2027-03-11T15:00Z",
    anchor: {
      kind: "instant",
      at: "2027-03-11T15:00:00.000Z",
      ianaZone: "Europe/Paris",
    },
  }),
  violation({
    ruleId: "A.SAME_TIME",
    message: "range from 2027-03-12",
    anchor: { kind: "date-range", from: "2027-03-12", to: "2027-03-14" },
  }),
  violation({
    ruleId: "A.SAME_TIME",
    message: "date 2027-03-12",
    anchor: { kind: "date", date: "2027-03-12" },
  }),
  // blocking with no anchor, and a booking anchor nobody knows: after the dated
  violation({ ruleId: "A.NO_ANCHOR", message: "no anchor" }),
  violation({
    ruleId: "A.UNKNOWN_BOOKING",
    message: "unknown booking",
    anchor: { kind: "booking", bookingId: "ghost" },
  }),
  // equal in everything but related bookings
  violation({
    ruleId: "A.TIE",
    message: "tie",
    anchor: { kind: "date", date: "2027-03-20" },
    relatedBookingIds: ["z"],
  }),
  violation({
    ruleId: "A.TIE",
    message: "tie",
    anchor: { kind: "date", date: "2027-03-20" },
    relatedBookingIds: ["a"],
  }),
];

vi.mock("./rules/registry", () => ({
  RULES: [
    {
      id: "TEST.FAKE",
      family: "A",
      evaluate: (): Violation[] => emitted,
    },
  ] satisfies RuleDefinition[],
}));

const context = () =>
  buildContext({
    bookings: [
      activity("b-1", ["2027-03-12T08:00", TOKYO], { title: "Booking b-1" }),
    ],
  });

describe("evaluateTrip ordering", () => {
  it("sorts by severity, then anchor time, then rule id, then message and related bookings", () => {
    expect(
      evaluateTrip(context()).map(
        (entry) => `${entry.severity}|${entry.ruleId}|${entry.message}`,
      ),
    ).toEqual([
      // blocking, by anchor time (the first three share 2027-03-11T15:00Z, so
      // rule id decides: A.SAME_TIME twice — message — then B.SAME_TIME)
      "blocking|A.SAME_TIME|date 2027-03-12",
      "blocking|A.SAME_TIME|range from 2027-03-12",
      "blocking|B.SAME_TIME|instant, 2027-03-11T15:00Z",
      "blocking|A.BOOKING|booking b-1, 2027-03-11T23:00Z",
      "blocking|B.LATE|instant, 2027-03-12T10:00Z",
      "blocking|A.TIE|tie",
      "blocking|A.TIE|tie",
      // no usable anchor: last among the blocking, by rule id
      "blocking|A.NO_ANCHOR|no anchor",
      "blocking|A.UNKNOWN_BOOKING|unknown booking",
      // then every warning, then every information
      "warning|A.EARLY|warning",
      "info|A.EARLY|info",
    ]);
  });

  it("breaks the very last tie on related booking ids", () => {
    const ties = evaluateTrip(context()).filter(
      (entry) => entry.ruleId === "A.TIE",
    );

    expect(ties.map((entry) => entry.relatedBookingIds)).toEqual([
      ["a"],
      ["z"],
    ]);
  });

  it("gives the same order whatever order the rules emit in", () => {
    const first = evaluateTrip(context());

    emitted.reverse();
    try {
      expect(evaluateTrip(context())).toEqual(first);
    } finally {
      emitted.reverse();
    }
  });
});
