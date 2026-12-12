import { describe, expect, it, vi } from "vitest";
import type { TripContext } from "./context";
import { evaluateTrip } from "./evaluate";
import type { RuleDefinition } from "./rules/rule";
import { buildContext } from "./testing/context-builder";
import type { Violation } from "./types";

function violation(overrides: Partial<Violation>): Violation {
  return {
    ruleId: "A.X",
    severity: "info",
    message: "m",
    affectedTravelers: [],
    relatedBookingIds: [],
    ...overrides,
  };
}

const emitted: Violation[] = [
  violation({ ruleId: "B.Z", severity: "info", message: "info" }),
  violation({ ruleId: "A.NIGHT", severity: "warning", message: "warning" }),
  violation({
    ruleId: "A.NIGHT",
    severity: "blocking",
    message: "later night",
    anchor: { kind: "date-range", from: "2027-03-14", to: "2027-03-15" },
  }),
  violation({
    ruleId: "A.NIGHT",
    severity: "blocking",
    message: "earlier night",
    anchor: { kind: "date-range", from: "2027-03-12", to: "2027-03-12" },
  }),
  violation({
    ruleId: "A.NIGHT",
    severity: "blocking",
    message: "booking anchor",
    anchor: { kind: "booking", bookingId: "b-1" },
  }),
  violation({
    ruleId: "A.NIGHT",
    severity: "blocking",
    message: "date anchor",
    anchor: { kind: "date", date: "2027-03-10" },
  }),
  violation({
    ruleId: "A.NIGHT",
    severity: "blocking",
    message: "no anchor",
  }),
  violation({ ruleId: "A.AFTER", severity: "blocking", message: "a" }),
  violation({
    ruleId: "A.AFTER",
    severity: "blocking",
    message: "b",
    relatedBookingIds: ["z"],
  }),
  violation({
    ruleId: "A.AFTER",
    severity: "blocking",
    message: "b",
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

describe("evaluateTrip ordering", () => {
  it("sorts by severity, then rule id, then anchor, then message, then related bookings", () => {
    const ctx: TripContext = buildContext();

    expect(
      evaluateTrip(ctx).map((entry) => `${entry.ruleId}|${entry.message}`),
    ).toEqual([
      "A.AFTER|a",
      "A.AFTER|b",
      "A.AFTER|b",
      "A.NIGHT|no anchor",
      "A.NIGHT|date anchor",
      "A.NIGHT|earlier night",
      "A.NIGHT|later night",
      "A.NIGHT|booking anchor",
      "A.NIGHT|warning",
      "B.Z|info",
    ]);
  });

  it("breaks the last tie on related booking ids", () => {
    const ties = evaluateTrip(buildContext()).filter(
      (entry) => entry.ruleId === "A.AFTER" && entry.message === "b",
    );

    expect(ties.map((entry) => entry.relatedBookingIds)).toEqual([
      ["a"],
      ["z"],
    ]);
  });

  it("gives the same order whatever order the rules emit in", () => {
    const first = evaluateTrip(buildContext());

    emitted.reverse();
    try {
      expect(evaluateTrip(buildContext())).toEqual(first);
    } finally {
      emitted.reverse();
    }
  });
});
