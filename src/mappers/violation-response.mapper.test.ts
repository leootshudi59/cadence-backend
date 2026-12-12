import { describe, expect, it } from "vitest";
import type { Violation } from "../domain/engine/types";
import {
  listTripViolationsResponseSchema,
  violationSchema,
} from "../dtos/violation";
import { violationResponse } from "./api-response.mapper";

const travelerId = "11111111-1111-4111-8111-111111111111";
const bookingId = "22222222-2222-4222-8222-222222222222";

const base: Violation = {
  ruleId: "A.NIGHT_WITHOUT_LODGING",
  severity: "blocking",
  message: "No lodging covers the night of 2027-03-13.",
  affectedTravelers: [travelerId],
  relatedBookingIds: [bookingId],
};

describe("violationResponse", () => {
  it("copies every field of a full violation", () => {
    const violation: Violation = {
      ...base,
      suggestion: "Book accommodation.",
      anchor: { kind: "date-range", from: "2027-03-13", to: "2027-03-14" },
    };

    const response = violationResponse(violation);

    expect(response).toEqual(violation);
    expect(violationSchema.parse(response)).toEqual(response);
  });

  it("omits suggestion and anchor instead of sending undefined", () => {
    const response = violationResponse(base);

    expect(Object.keys(response).sort()).toEqual([
      "affectedTravelers",
      "message",
      "relatedBookingIds",
      "ruleId",
      "severity",
    ]);
  });

  it("copies the arrays so later changes cannot reach the engine's output", () => {
    const response = violationResponse(base);

    expect(response.affectedTravelers).not.toBe(base.affectedTravelers);
    expect(response.relatedBookingIds).not.toBe(base.relatedBookingIds);
  });

  it.each([
    { kind: "date", date: "2027-03-10" },
    { kind: "date-range", from: "2027-03-10", to: "2027-03-12" },
    { kind: "booking", bookingId },
    {
      kind: "instant",
      at: "2027-04-01T11:50:00.000Z",
      ianaZone: "Europe/Helsinki",
    },
  ] as const)(
    "round-trips a %s anchor through the response schema",
    (anchor) => {
      const response = violationResponse({ ...base, anchor });

      expect(violationSchema.parse(response).anchor).toEqual(anchor);
    },
  );
});

describe("violation response schema", () => {
  it("accepts an empty list", () => {
    expect(listTripViolationsResponseSchema.parse([])).toEqual([]);
  });

  it.each([
    "A.night-without-lodging",
    "NIGHT",
    "A.",
    "a.NIGHT",
    "Z.NIGHT",
    "A.NIGHT_2027-03-10",
  ])("rejects the rule id %s", (ruleId) => {
    expect(violationSchema.safeParse({ ...base, ruleId }).success).toBe(false);
  });

  it.each([
    { kind: "instant", at: "2027-04-01 11:50", ianaZone: "Europe/Helsinki" },
    { kind: "instant", at: "2027-04-01T11:50:00.000Z", ianaZone: "" },
    { kind: "instant", at: "2027-04-01T11:50:00.000Z" },
    {
      kind: "instant",
      at: "2027-04-01T11:50:00.000Z",
      ianaZone: "Asia/Tokyo",
      extra: 1,
    },
  ])("rejects a malformed instant anchor %j", (anchor) => {
    expect(violationSchema.safeParse({ ...base, anchor }).success).toBe(false);
  });

  it("rejects an unknown severity and an unknown field", () => {
    expect(
      violationSchema.safeParse({ ...base, severity: "fatal" }).success,
    ).toBe(false);
    expect(
      violationSchema.safeParse({ ...base, internalScore: 3 }).success,
    ).toBe(false);
  });
});
