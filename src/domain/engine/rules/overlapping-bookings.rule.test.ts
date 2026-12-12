import { describe, expect, it } from "vitest";
import type {
  EvaluationBooking,
  EvaluationBookingKind,
  TripContext,
} from "../context";
import {
  activity,
  buildContext,
  buildTrip,
  endpoint,
  lodging,
  PARIS,
  TOKYO,
  transport,
  type LegMoments,
  type Moment,
} from "../testing/context-builder";
import {
  OVERLAPPING_BOOKINGS_RULE_ID,
  overlappingBookingsRule,
} from "./overlapping-bookings.rule";

function evaluate(overrides: Partial<TripContext> = {}) {
  return overlappingBookingsRule.evaluate(buildContext(overrides));
}

/** A timed activity (or restaurant) for the given travelers. */
function timed(
  id: string,
  start: Moment,
  end: Moment | null,
  travelerIds: readonly string[] = ["traveler-1"],
  overrides: Partial<EvaluationBooking> = {},
): EvaluationBooking {
  return activity(id, start, {
    end: end === null ? null : endpoint(end),
    travelerIds,
    title: `Booking ${id}`,
    ...overrides,
  });
}

/** A one-leg transport booking for the given travelers. */
function ride(
  id: string,
  kind: EvaluationBookingKind,
  start: Moment,
  end: Moment | null,
  travelerIds: readonly string[] = ["traveler-1"],
): EvaluationBooking {
  return transport(id, kind, [[start, end]], {
    travelerIds,
    title: `Booking ${id}`,
  });
}

const DAY = "2027-03-12";

describe("B.OVERLAPPING_BOOKINGS", () => {
  it("is registered under family B with a stable id", () => {
    expect(overlappingBookingsRule.id).toBe("B.OVERLAPPING_BOOKINGS");
    expect(overlappingBookingsRule.id).toBe(OVERLAPPING_BOOKINGS_RULE_ID);
    expect(overlappingBookingsRule.family).toBe("B");
  });

  it("flags a flight and a tour that overlap for the same traveler, and explains it", () => {
    const tour = timed(
      "tour",
      [`${DAY}T10:00`, TOKYO],
      [`${DAY}T13:00`, TOKYO],
    );
    const flight = ride(
      "flight",
      "flight",
      [`${DAY}T12:00`, TOKYO],
      [`${DAY}T15:00`, TOKYO],
    );

    expect(evaluate({ bookings: [tour, flight] })).toEqual([
      {
        ruleId: "B.OVERLAPPING_BOOKINGS",
        severity: "blocking",
        message:
          '"Booking flight" and "Booking tour" overlap from 2027-03-12 12:00 (Asia/Tokyo) to 2027-03-12 13:00 (Asia/Tokyo) for at least one shared traveler.',
        affectedTravelers: ["traveler-1"],
        relatedBookingIds: ["flight", "tour"],
        suggestion:
          "Move one of the two bookings so the shared traveler is not in two places at once.",
        anchor: {
          kind: "instant",
          at: "2027-03-12T03:00:00.000Z",
          ianaZone: "Asia/Tokyo",
        },
      },
    ]);
  });

  describe("travelers", () => {
    const a = timed("a", [`${DAY}T10:00`, TOKYO], [`${DAY}T12:00`, TOKYO]);

    it("flags overlapping bookings that share at least one of several travelers", () => {
      const b = timed(
        "b",
        [`${DAY}T11:00`, TOKYO],
        [`${DAY}T13:00`, TOKYO],
        ["traveler-2", "traveler-3"],
      );

      const [violation] = evaluate({
        bookings: [
          { ...a, travelerIds: ["traveler-1", "traveler-2"] },
          { ...b, travelerIds: ["traveler-2", "traveler-3"] },
        ],
      });

      expect(violation?.affectedTravelers).toEqual(["traveler-2"]);
    });

    it("does not flag overlapping bookings for different travelers", () => {
      const b = timed(
        "b",
        [`${DAY}T11:00`, TOKYO],
        [`${DAY}T13:00`, TOKYO],
        ["traveler-2"],
      );

      expect(evaluate({ bookings: [a, b] })).toEqual([]);
    });

    it("does not compare bookings with no assigned traveler: nothing says whom they concern", () => {
      const left = timed(
        "a",
        [`${DAY}T10:00`, TOKYO],
        [`${DAY}T12:00`, TOKYO],
        [],
      );
      const right = timed(
        "b",
        [`${DAY}T11:00`, TOKYO],
        [`${DAY}T13:00`, TOKYO],
        [],
      );

      expect(evaluate({ bookings: [left, right] })).toEqual([]);
      expect(
        evaluate({
          bookings: [
            left,
            timed("c", [`${DAY}T11:00`, TOKYO], [`${DAY}T13:00`, TOKYO]),
          ],
        }),
      ).toEqual([]);
    });

    it("lists every traveler the two bookings share while they overlap, sorted", () => {
      const left = timed(
        "a",
        [`${DAY}T10:00`, TOKYO],
        [`${DAY}T12:00`, TOKYO],
        ["traveler-c", "traveler-a", "traveler-x"],
      );
      const right = timed(
        "b",
        [`${DAY}T11:00`, TOKYO],
        [`${DAY}T13:00`, TOKYO],
        ["traveler-b", "traveler-c", "traveler-a"],
      );

      const [violation] = evaluate({ bookings: [left, right] });

      expect(violation?.affectedTravelers).toEqual([
        "traveler-a",
        "traveler-c",
      ]);
    });

    it("reads the travelers of a single flight leg, not the whole booking", () => {
      // traveler-2 flies only the second leg of the booking.
      const legs: LegMoments[] = [
        [
          [`${DAY}T08:00`, PARIS],
          [`${DAY}T10:00`, "Europe/Berlin"],
          ["traveler-1"],
        ],
        [
          [`${DAY}T12:00`, "Europe/Berlin"],
          [`${DAY}T14:00`, "Europe/Rome"],
          ["traveler-1", "traveler-2"],
        ],
      ];
      const flight = transport("flight", "flight", legs, {
        travelerIds: ["traveler-1", "traveler-2"],
        title: "Booking flight",
      });
      // traveler-2 has a tour during the FIRST leg only: they are not on it.
      const duringFirstLeg = timed(
        "tour-1",
        [`${DAY}T07:30`, PARIS],
        [`${DAY}T08:30`, PARIS],
        ["traveler-2"],
      );
      const duringSecondLeg = timed(
        "tour-2",
        [`${DAY}T12:30`, "Europe/Berlin"],
        [`${DAY}T13:30`, "Europe/Berlin"],
        ["traveler-2"],
      );

      expect(evaluate({ bookings: [flight, duringFirstLeg] })).toEqual([]);

      const [violation] = evaluate({ bookings: [flight, duringSecondLeg] });
      expect(violation?.relatedBookingIds).toEqual(["flight", "tour-2"]);
      expect(violation?.affectedTravelers).toEqual(["traveler-2"]);
    });
  });

  describe("which kinds can conflict", () => {
    const tour = timed(
      "tour",
      [`${DAY}T10:00`, TOKYO],
      [`${DAY}T14:00`, TOKYO],
    );

    it.each(["flight", "train", "bus", "ferry", "transfer"] as const)(
      "flags a %s that overlaps a tour for the same traveler",
      (kind) => {
        const trip = ride(
          "ride",
          kind,
          [`${DAY}T11:00`, TOKYO],
          [`${DAY}T12:00`, TOKYO],
        );

        expect(evaluate({ bookings: [tour, trip] })).toHaveLength(1);
      },
    );

    it("flags a restaurant that overlaps a tour", () => {
      const dinner = timed(
        "dinner",
        [`${DAY}T13:00`, TOKYO],
        [`${DAY}T15:00`, TOKYO],
        ["traveler-1"],
        { kind: "restaurant" },
      );

      expect(evaluate({ bookings: [tour, dinner] })).toHaveLength(1);
    });

    it("flags two overlapping transports for the same traveler", () => {
      const first = ride(
        "first",
        "train",
        [`${DAY}T10:00`, TOKYO],
        [`${DAY}T12:00`, TOKYO],
      );
      const second = ride(
        "second",
        "flight",
        [`${DAY}T11:00`, TOKYO],
        [`${DAY}T13:00`, TOKYO],
      );

      expect(evaluate({ bookings: [first, second] })).toHaveLength(1);
    });

    it("never flags lodging against a flight, a tour or anything else", () => {
      const stay = lodging(
        "hotel",
        [`${DAY}T00:00`, TOKYO],
        ["2027-03-15T10:00", TOKYO],
        { travelerIds: ["traveler-1"] },
      );
      // The flight and the tour do not touch each other; only the stay spans
      // them both.
      const flight = ride(
        "flight",
        "flight",
        [`${DAY}T15:00`, TOKYO],
        [`${DAY}T17:00`, TOKYO],
      );

      expect(evaluate({ bookings: [stay, flight, tour] })).toEqual([]);
      expect(evaluate({ bookings: [stay, tour] })).toEqual([]);
      expect(evaluate({ bookings: [stay, flight] })).toEqual([]);
    });

    it("does not judge two overlapping lodging stays yet", () => {
      const first = lodging(
        "hotel-a",
        [`${DAY}T15:00`, TOKYO],
        ["2027-03-14T11:00", TOKYO],
        { travelerIds: ["traveler-1"] },
      );
      const second = lodging(
        "hotel-b",
        ["2027-03-13T15:00", TOKYO],
        ["2027-03-15T11:00", TOKYO],
        { travelerIds: ["traveler-1"] },
      );

      expect(evaluate({ bookings: [first, second] })).toEqual([]);
    });

    it.each(["car-rental", "other"] as const)(
      "never flags a %s: it is background state, not a place to be",
      (kind) => {
        const background = timed(
          "background",
          [`${DAY}T09:00`, TOKYO],
          ["2027-03-15T09:00", TOKYO],
          ["traveler-1"],
          { kind },
        );

        expect(evaluate({ bookings: [background, tour] })).toEqual([]);
      },
    );
  });

  describe("interval edges", () => {
    it("does not flag bookings that touch: one ends at the very moment the next begins", () => {
      const first = timed(
        "a",
        [`${DAY}T10:00`, TOKYO],
        [`${DAY}T12:00`, TOKYO],
      );
      const second = timed(
        "b",
        [`${DAY}T12:00`, TOKYO],
        [`${DAY}T14:00`, TOKYO],
      );

      expect(evaluate({ bookings: [first, second] })).toEqual([]);
    });

    it("flags a one-minute overlap", () => {
      const first = timed(
        "a",
        [`${DAY}T10:00`, TOKYO],
        [`${DAY}T12:01`, TOKYO],
      );
      const second = timed(
        "b",
        [`${DAY}T12:00`, TOKYO],
        [`${DAY}T14:00`, TOKYO],
      );

      expect(evaluate({ bookings: [first, second] })).toHaveLength(1);
    });

    it("flags one booking that contains the other", () => {
      const outer = timed(
        "outer",
        [`${DAY}T09:00`, TOKYO],
        [`${DAY}T18:00`, TOKYO],
      );
      const inner = timed(
        "inner",
        [`${DAY}T12:00`, TOKYO],
        [`${DAY}T13:00`, TOKYO],
      );

      const [violation] = evaluate({ bookings: [outer, inner] });

      expect(violation?.anchor).toMatchObject({
        at: "2027-03-12T03:00:00.000Z",
      });
      expect(violation?.message).toContain("from 2027-03-12 12:00");
      expect(violation?.message).toContain("to 2027-03-12 13:00");
    });

    it("never invents a duration: no end, zero length or an end before the start are not compared", () => {
      const open = timed("open", [`${DAY}T10:00`, TOKYO], null);
      const zero = timed(
        "zero",
        [`${DAY}T11:00`, TOKYO],
        [`${DAY}T11:00`, TOKYO],
      );
      const backwards = timed(
        "back",
        [`${DAY}T12:30`, TOKYO],
        [`${DAY}T11:30`, TOKYO],
      );
      const real = timed(
        "real",
        [`${DAY}T09:00`, TOKYO],
        [`${DAY}T18:00`, TOKYO],
      );

      expect(evaluate({ bookings: [open, zero, backwards, real] })).toEqual([]);
    });

    it("skips a transport leg with no recorded arrival", () => {
      const open = transport(
        "open",
        "train",
        [[[`${DAY}T10:00`, TOKYO], null]],
        {
          travelerIds: ["traveler-1"],
        },
      );
      const real = timed(
        "real",
        [`${DAY}T09:00`, TOKYO],
        [`${DAY}T18:00`, TOKYO],
      );

      expect(evaluate({ bookings: [open, real] })).toEqual([]);
    });

    it("does not compare a booking with itself", () => {
      // Two legs of one booking that (wrongly) overlap each other.
      const odd = transport(
        "odd",
        "flight",
        [
          [
            [`${DAY}T10:00`, TOKYO],
            [`${DAY}T13:00`, TOKYO],
          ],
          [
            [`${DAY}T12:00`, TOKYO],
            [`${DAY}T15:00`, TOKYO],
          ],
        ],
        { travelerIds: ["traveler-1"] },
      );

      expect(evaluate({ bookings: [odd] })).toEqual([]);
    });
  });

  describe("time zones, midnight and daylight saving", () => {
    it("compares real instants: wall clocks that look apart can overlap", () => {
      // 10:00-12:00 in Tokyo is 01:00Z-03:00Z; 02:30-04:00 in London (GMT in
      // March) is 02:30Z-04:00Z. The clocks say 10:00 and 02:30.
      const tokyo = timed(
        "tokyo",
        [`${DAY}T10:00`, TOKYO],
        [`${DAY}T12:00`, TOKYO],
      );
      const london = ride(
        "london",
        "transfer",
        [`${DAY}T02:30`, "Europe/London"],
        [`${DAY}T04:00`, "Europe/London"],
      );

      const [violation] = evaluate({ bookings: [tokyo, london] });

      expect(violation?.anchor).toEqual({
        kind: "instant",
        at: "2027-03-12T02:30:00.000Z",
        ianaZone: "Europe/London",
      });
      expect(violation?.message).toContain(
        "from 2027-03-12 02:30 (Europe/London)",
      );
      expect(violation?.message).toContain("to 2027-03-12 12:00 (Asia/Tokyo)");
    });

    it("compares real instants: wall clocks that look overlapping can be apart", () => {
      // Both read 10:00-12:00 on the wall, but Tokyo is nine hours ahead.
      const tokyo = timed(
        "tokyo",
        [`${DAY}T10:00`, TOKYO],
        [`${DAY}T12:00`, TOKYO],
      );
      const paris = timed(
        "paris",
        [`${DAY}T10:00`, "Europe/London"],
        [`${DAY}T12:00`, "Europe/London"],
      );

      expect(evaluate({ bookings: [tokyo, paris] })).toEqual([]);
    });

    it("flags an overlap that straddles midnight", () => {
      const late = timed(
        "late",
        ["2027-03-12T22:00", PARIS],
        ["2027-03-13T00:30", PARIS],
      );
      const early = timed(
        "early",
        ["2027-03-13T00:00", PARIS],
        ["2027-03-13T01:00", PARIS],
      );

      const [violation] = evaluate({ bookings: [late, early] });

      expect(violation?.message).toContain("from 2027-03-13 00:00");
      expect(violation?.message).toContain("to 2027-03-13 00:30");
    });

    it("does not flag bookings that meet exactly at midnight", () => {
      const late = timed(
        "late",
        ["2027-03-12T22:00", PARIS],
        ["2027-03-13T00:00", PARIS],
      );
      const early = timed(
        "early",
        ["2027-03-13T00:00", PARIS],
        ["2027-03-13T01:00", PARIS],
      );

      expect(evaluate({ bookings: [late, early] })).toEqual([]);
    });

    it("overlaps across several days", () => {
      const cruise = ride(
        "cruise",
        "ferry",
        ["2027-03-12T20:00", PARIS],
        ["2027-03-15T08:00", PARIS],
      );
      const dinner = timed(
        "dinner",
        ["2027-03-14T19:00", PARIS],
        ["2027-03-14T21:00", PARIS],
      );

      expect(evaluate({ bookings: [cruise, dinner] })).toHaveLength(1);
    });

    it("counts real time on the spring-forward day", () => {
      // 2027-03-28 in Paris: 01:30 CET is 00:30Z; 03:30 CEST is 01:30Z. The
      // second booking starts at 03:00 CEST (01:00Z), inside the first.
      const first = timed(
        "a",
        ["2027-03-28T01:30", PARIS],
        ["2027-03-28T03:30", PARIS],
      );
      const second = timed(
        "b",
        ["2027-03-28T03:00", PARIS],
        ["2027-03-28T04:00", PARIS],
      );

      const [violation] = evaluate({ bookings: [first, second] });

      expect(violation?.anchor).toMatchObject({
        at: "2027-03-28T01:00:00.000Z",
      });
    });

    it("counts real time on the fall-back day, when a wall-clock hour happens twice", () => {
      // 2027-10-31 in Paris: 02:30 CEST (00:30Z) to 02:20 CET (01:20Z) is 50
      // real minutes. The second booking starts at 02:10 CET (01:10Z).
      const first = timed(
        "a",
        ["2027-10-31T02:30:00+02:00", PARIS],
        ["2027-10-31T02:20:00+01:00", PARIS],
      );
      const second = timed(
        "b",
        ["2027-10-31T02:10:00+01:00", PARIS],
        ["2027-10-31T03:30:00+01:00", PARIS],
      );

      expect(evaluate({ bookings: [first, second] })).toHaveLength(1);
    });
  });

  describe("how overlaps are reported", () => {
    it("reports one violation per pair of bookings, for the earliest overlap", () => {
      const tour = timed(
        "tour",
        [`${DAY}T07:00`, PARIS],
        [`${DAY}T16:00`, PARIS],
      );
      const flight = transport(
        "flight",
        "flight",
        [
          [
            [`${DAY}T08:00`, PARIS],
            [`${DAY}T10:00`, "Europe/Berlin"],
          ],
          [
            [`${DAY}T12:00`, "Europe/Berlin"],
            [`${DAY}T14:00`, "Europe/Rome"],
          ],
        ],
        { travelerIds: ["traveler-1"], title: "Booking flight" },
      );

      const violations = evaluate({ bookings: [tour, flight] });

      expect(violations).toHaveLength(1);
      expect(violations[0]?.anchor).toMatchObject({
        at: "2027-03-12T07:00:00.000Z",
      });
    });

    it("reports separate pairs separately", () => {
      const a = timed("a", [`${DAY}T10:00`, TOKYO], [`${DAY}T12:00`, TOKYO]);
      const b = timed("b", [`${DAY}T11:00`, TOKYO], [`${DAY}T13:00`, TOKYO]);
      const c = timed("c", [`${DAY}T12:30`, TOKYO], [`${DAY}T14:00`, TOKYO]);

      const violations = evaluate({ bookings: [a, b, c] });

      expect(
        violations.map((violation) => violation.relatedBookingIds),
      ).toEqual([
        ["a", "b"],
        ["b", "c"],
      ]);
    });

    it("lists the two bookings' ids in sorted order whatever the input order", () => {
      const z = timed("z", [`${DAY}T10:00`, TOKYO], [`${DAY}T12:00`, TOKYO]);
      const a = timed("a", [`${DAY}T11:00`, TOKYO], [`${DAY}T13:00`, TOKYO]);

      expect(evaluate({ bookings: [z, a] })[0]?.relatedBookingIds).toEqual([
        "a",
        "z",
      ]);
    });
  });

  describe("bookings and trips that do not count", () => {
    const first = timed("a", [`${DAY}T10:00`, TOKYO], [`${DAY}T12:00`, TOKYO]);
    const second = timed("b", [`${DAY}T11:00`, TOKYO], [`${DAY}T13:00`, TOKYO]);

    it("ignores a cancelled booking and counts a pending one", () => {
      expect(
        evaluate({ bookings: [first, { ...second, status: "cancelled" }] }),
      ).toEqual([]);
      expect(
        evaluate({ bookings: [first, { ...second, status: "pending" }] }),
      ).toHaveLength(1);
    });

    it.each(["past", "cancelled"] as const)(
      "does not evaluate a %s trip",
      (status) => {
        expect(
          evaluate({ trip: buildTrip({ status }), bookings: [first, second] }),
        ).toEqual([]);
      },
    );

    it.each(["draft", "planned", "ongoing"] as const)(
      "evaluates a %s trip",
      (status) => {
        expect(
          evaluate({ trip: buildTrip({ status }), bookings: [first, second] }),
        ).toHaveLength(1);
      },
    );

    it("is silent for an empty trip", () => {
      expect(evaluate({ bookings: [] })).toEqual([]);
    });
  });

  it("is deterministic and independent of booking order", () => {
    const bookings = [
      timed("a", [`${DAY}T10:00`, TOKYO], [`${DAY}T12:00`, TOKYO]),
      timed("b", [`${DAY}T11:00`, TOKYO], [`${DAY}T13:00`, TOKYO]),
      timed("c", [`${DAY}T12:30`, TOKYO], [`${DAY}T14:00`, TOKYO]),
    ];

    const sorted = (list: EvaluationBooking[]) =>
      evaluate({ bookings: list })
        .map((violation) => violation.relatedBookingIds.join("+"))
        .sort();

    expect(evaluate({ bookings })).toEqual(evaluate({ bookings }));
    expect(sorted([...bookings].reverse())).toEqual(sorted(bookings));
    expect(sorted(bookings)).toEqual(["a+b", "b+c"]);
  });
});
