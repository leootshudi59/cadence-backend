import { describe, expect, it, vi } from "vitest";
import { createInstant } from "../time";
import { evaluateTrip } from "./evaluate";
import {
  buildContext,
  buildTrip,
  coveredTokyoBookings,
  everyRuleFiresContext,
  lodging,
  PARIS,
  TOKYO,
  transport,
} from "./testing/context-builder";

describe("evaluateTrip", () => {
  it("returns no violations for an empty context", () => {
    expect(evaluateTrip(buildContext())).toEqual([]);
  });

  it("returns no violations for a complete trip", () => {
    expect(
      evaluateTrip(buildContext({ bookings: coveredTokyoBookings() })),
    ).toEqual([]);
  });

  it("returns no violations for a trip with no bookings, whatever its dates", () => {
    expect(
      evaluateTrip(
        buildContext({
          trip: buildTrip({ startDate: "2027-03-01", endDate: "2027-06-30" }),
        }),
      ),
    ).toEqual([]);
  });

  it("returns the violations of every family A rule, ordered by anchor time then rule id", () => {
    // Paris → London only: no way in, no way out, every night of the trip open.
    // Same severity, so the order is by anchor time: the way in and the nights
    // both start on the 10th (tie → rule id), the way out is on the 17th.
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

    expect(evaluateTrip(ctx).map((violation) => violation.ruleId)).toEqual([
      "A.MISSING_OUTBOUND",
      "A.NIGHT_WITHOUT_LODGING",
      "A.MISSING_RETURN",
    ]);
  });

  it("orders families A and B together: severity, then anchor time, then rule id", () => {
    const violations = evaluateTrip(everyRuleFiresContext());

    expect(
      violations.map((violation) => [violation.severity, violation.ruleId]),
    ).toEqual([
      // blocking, earliest anchor first: the 35-minute connection is on the
      // 26th, the overlapping tour and lunch on the 27th
      ["blocking", "B.CONNECTION_TOO_SHORT"],
      ["blocking", "B.OVERLAPPING_BOOKINGS"],
      // warnings, all anchored to the start of the 26th except the way out
      // (the 30th): rule id breaks the tie
      ["warning", "A.MISSING_OUTBOUND"],
      ["warning", "A.NIGHT_WITHOUT_LODGING"],
      ["warning", "A.MISSING_RETURN"],
      // information last, whatever its date
      ["info", "B.TIMEZONE_SHIFT_DURING_TRIP"],
    ]);
  });

  it("gives a family B result the same order in every run and for every booking order", () => {
    const ctx = everyRuleFiresContext();
    const reversed = { ...ctx, bookings: [...ctx.bookings].reverse() };

    expect(evaluateTrip(ctx)).toEqual(evaluateTrip(ctx));
    expect(evaluateTrip(reversed)).toEqual(evaluateTrip(ctx));
  });

  it("is deterministic: same input and same now give the same output", () => {
    const ctx = buildContext({
      bookings: coveredTokyoBookings().filter(
        (booking) => booking.id !== "hotel-b",
      ),
    });

    expect(evaluateTrip(ctx)).toEqual(evaluateTrip(ctx));
    expect(evaluateTrip(ctx)).toHaveLength(1);
  });

  it("does not depend on the order of the bookings", () => {
    const bookings = coveredTokyoBookings().filter(
      (booking) => booking.id !== "hotel-b",
    );

    expect(
      evaluateTrip(buildContext({ bookings: [...bookings].reverse() })),
    ).toEqual(evaluateTrip(buildContext({ bookings })));
  });

  it("never reads the system clock", () => {
    const ctx = buildContext({
      bookings: [
        lodging(
          "hotel",
          ["2027-03-10T15:00", TOKYO],
          ["2027-03-12T10:00", TOKYO],
        ),
      ],
    });

    vi.useFakeTimers();
    try {
      vi.setSystemTime("2001-01-01T00:00:00Z");
      const early = evaluateTrip(ctx);
      vi.setSystemTime("2099-12-31T23:59:59Z");
      const late = evaluateTrip(ctx);

      expect(late).toEqual(early);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not change its answer when only the injected now changes", () => {
    const bookings = coveredTokyoBookings().slice(0, 2);
    const earlier = buildContext({ bookings });
    const later = buildContext({
      bookings,
      now: createInstant({ local: "2027-03-12T12:00", ianaZone: TOKYO }),
    });

    // Family A reads dates and bookings, not the current time.
    expect(evaluateTrip(later)).toEqual(evaluateTrip(earlier));
  });

  it("does not mutate its input", () => {
    const bookings = coveredTokyoBookings().slice(0, 2);
    const ctx = buildContext({ bookings });
    const before = JSON.stringify({
      trip: ctx.trip,
      participants: ctx.participants,
      bookings: ctx.bookings.map((booking) => booking.id),
    });

    evaluateTrip(ctx);

    expect(
      JSON.stringify({
        trip: ctx.trip,
        participants: ctx.participants,
        bookings: ctx.bookings.map((booking) => booking.id),
      }),
    ).toBe(before);
  });
});
