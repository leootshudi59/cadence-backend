import { describe, expect, it } from "vitest";
import { evaluateTrip } from "../evaluate";
import {
  buildContext,
  everyRuleFiresContext,
  PARIS,
  transport,
} from "../testing/context-builder";
import { RULES } from "./registry";

describe("rule registry", () => {
  it("lists the three family A rules and the three family B rules", () => {
    expect(RULES.map((rule) => rule.id).sort()).toEqual([
      "A.MISSING_OUTBOUND",
      "A.MISSING_RETURN",
      "A.NIGHT_WITHOUT_LODGING",
      "B.CONNECTION_TOO_SHORT",
      "B.OVERLAPPING_BOOKINGS",
      "B.TIMEZONE_SHIFT_DURING_TRIP",
    ]);
    expect(
      RULES.filter((rule) => rule.family === "A").map((rule) => rule.id),
    ).toHaveLength(3);
    expect(
      RULES.filter((rule) => rule.family === "B").map((rule) => rule.id),
    ).toHaveLength(3);
  });

  it("gives every rule a unique, stable id that starts with its family", () => {
    const ids = RULES.map((rule) => rule.id);

    expect(new Set(ids).size).toBe(ids.length);

    for (const rule of RULES) {
      expect(rule.id).toMatch(/^[A-H]\.[A-Z][A-Z0-9_]*$/);
      expect(rule.id.startsWith(`${rule.family}.`)).toBe(true);
    }
  });

  it("never builds a rule id from a date, a year or a random value", () => {
    for (const rule of RULES) {
      expect(rule.id).not.toMatch(/\d{4}/);
      expect(rule.id).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
    }
  });

  it("is silent for every rule on an empty trip", () => {
    for (const rule of RULES) {
      expect(rule.evaluate(buildContext())).toEqual([]);
    }
  });

  it("makes every rule fire on one trip, each violation carrying its own rule id", () => {
    const ctx = everyRuleFiresContext();

    for (const rule of RULES) {
      const violations = rule.evaluate(ctx);
      expect(violations.length, rule.id).toBeGreaterThan(0);
      for (const violation of violations) {
        expect(violation.ruleId).toBe(rule.id);
      }
    }
  });

  it("reports every family A gap as a warning: blocking is reserved for family B", () => {
    const ctx = buildContext({
      bookings: [
        transport("hop", "flight", [
          [
            ["2027-03-10T08:00", PARIS],
            ["2027-03-10T09:00", "Europe/London"],
          ],
        ]),
      ],
    });

    const familyA = RULES.filter((rule) => rule.family === "A");
    expect(familyA).toHaveLength(3);

    for (const rule of familyA) {
      const violations = rule.evaluate(ctx);
      expect(violations.length, rule.id).toBeGreaterThan(0);
      for (const violation of violations) {
        expect(violation.severity, rule.id).toBe("warning");
      }
    }
  });

  it("keeps blocking for what cannot happen as entered, and info for what is only worth knowing", () => {
    const bySeverity = new Map<string, string>();

    for (const violation of evaluateTrip(everyRuleFiresContext())) {
      bySeverity.set(violation.ruleId, violation.severity);
    }

    expect(Object.fromEntries(bySeverity)).toEqual({
      "A.MISSING_OUTBOUND": "warning",
      "A.MISSING_RETURN": "warning",
      "A.NIGHT_WITHOUT_LODGING": "warning",
      "B.CONNECTION_TOO_SHORT": "blocking",
      "B.OVERLAPPING_BOOKINGS": "blocking",
      "B.TIMEZONE_SHIFT_DURING_TRIP": "info",
    });
  });
});
