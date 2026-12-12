import { describe, expect, it } from "vitest";
import { buildContext, PARIS, transport } from "../testing/context-builder";
import { RULES } from "./registry";

describe("rule registry", () => {
  it("lists the three family A rules", () => {
    expect(RULES.map((rule) => rule.id).sort()).toEqual([
      "A.MISSING_OUTBOUND",
      "A.MISSING_RETURN",
      "A.NIGHT_WITHOUT_LODGING",
    ]);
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

  it("only emits violations carrying the id of the rule that produced them", () => {
    // A flight that touches neither end of the Tokyo trip, and nothing else:
    // no way in, no way out, and every night open. All three rules fire.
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

    let emitted = 0;
    for (const rule of RULES) {
      const violations = rule.evaluate(ctx);
      emitted += violations.length;
      expect(violations.length, rule.id).toBeGreaterThan(0);
      for (const violation of violations) {
        expect(violation.ruleId).toBe(rule.id);
      }
    }
    expect(emitted).toBe(3);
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
    expect(familyA).toHaveLength(RULES.length);

    for (const rule of familyA) {
      const violations = rule.evaluate(ctx);
      expect(violations.length, rule.id).toBeGreaterThan(0);
      for (const violation of violations) {
        expect(violation.severity, rule.id).toBe("warning");
      }
    }
  });
});
