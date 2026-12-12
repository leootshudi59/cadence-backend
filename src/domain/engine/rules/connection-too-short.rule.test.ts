import { describe, expect, it } from "vitest";
import type { EvaluationBooking, TripContext } from "../context";
import {
  accepted,
  buildContext,
  buildTrip,
  PARIS,
  TOKYO,
  transport,
  type LegMoments,
} from "../testing/context-builder";
import { createInstant } from "../../time";
import {
  CONNECTION_INFEASIBLE_BELOW_MINUTES,
  CONNECTION_RISKY_BELOW_MINUTES,
  CONNECTION_TOO_SHORT_RULE_ID,
  connectionTooShortRule,
} from "./connection-too-short.rule";

const HELSINKI = "Europe/Helsinki";

function evaluate(overrides: Partial<TripContext> = {}) {
  return connectionTooShortRule.evaluate(buildContext(overrides));
}

/** `local` plus a number of minutes, as a local ISO string in the same zone. */
function plusMinutes(local: string, zone: string, minutes: number): string {
  const text = createInstant({ local, ianaZone: zone })
    .plus({ minutes })
    .toFormat("yyyy-MM-dd'T'HH:mm:ss");
  return text;
}

/**
 * CDG → HEL → NRT, as in the hostile fixture: the first leg lands in Helsinki
 * at 14:50, the second leaves `connection` minutes later.
 */
function viaHelsinki(
  connection: number,
  overrides: Partial<EvaluationBooking> = {},
): EvaluationBooking {
  return transport(
    "via-helsinki",
    "flight",
    [
      [
        ["2027-04-01T10:50", PARIS],
        ["2027-04-01T14:50", HELSINKI],
      ],
      [
        [plusMinutes("2027-04-01T14:50", HELSINKI, connection), HELSINKI],
        ["2027-04-02T12:55", TOKYO],
      ],
    ],
    { title: "Paris to Tokyo via Helsinki", ...overrides },
  );
}

describe("B.CONNECTION_TOO_SHORT", () => {
  it("is registered under family B with a stable id", () => {
    expect(connectionTooShortRule.id).toBe("B.CONNECTION_TOO_SHORT");
    expect(connectionTooShortRule.id).toBe(CONNECTION_TOO_SHORT_RULE_ID);
    expect(connectionTooShortRule.family).toBe("B");
  });

  it("keeps the provisional thresholds as named constants", () => {
    expect(CONNECTION_RISKY_BELOW_MINUTES).toBe(60);
    expect(CONNECTION_INFEASIBLE_BELOW_MINUTES).toBe(45);
  });

  it("flags the 35-minute Helsinki connection as blocking and explains it in local times", () => {
    expect(evaluate({ bookings: [viaHelsinki(35)] })).toEqual([
      {
        ruleId: "B.CONNECTION_TOO_SHORT",
        severity: "blocking",
        message:
          'Connection of 35 minutes between legs 1 and 2 of "Paris to Tokyo via Helsinki": arrives 2027-04-01 14:50 (Europe/Helsinki), departs 2027-04-01 15:25 (Europe/Helsinki). Under 45 minutes is treated as infeasible and under 60 as risky.',
        affectedTravelers: [],
        relatedBookingIds: ["via-helsinki"],
        suggestion:
          "Allow at least 60 minutes between the two legs, or rebook so the connection is longer.",
        anchor: {
          kind: "instant",
          at: "2027-04-01T11:50:00.000Z",
          ianaZone: "Europe/Helsinki",
        },
      },
    ]);
  });

  describe("exact threshold boundaries", () => {
    it.each([
      [44, "blocking"],
      [45, "warning"],
      [59, "warning"],
    ] as const)("a %i-minute connection is %s", (minutes, severity) => {
      const violations = evaluate({ bookings: [viaHelsinki(minutes)] });

      expect(violations).toHaveLength(1);
      expect(violations[0]?.severity).toBe(severity);
    });

    it.each([60, 61, 90, 600])("a %i-minute connection is fine", (minutes) => {
      expect(evaluate({ bookings: [viaHelsinki(minutes)] })).toEqual([]);
    });

    it("compares to the second: 44:59 is blocking, 45:00 is a warning", () => {
      const at = (departure: string): EvaluationBooking =>
        transport("b", "flight", [
          [
            ["2027-04-01T10:50", PARIS],
            ["2027-04-01T14:50:00", HELSINKI],
          ],
          [
            [departure, HELSINKI],
            ["2027-04-02T12:55", TOKYO],
          ],
        ]);

      expect(
        evaluate({ bookings: [at("2027-04-01T15:34:59")] })[0]?.severity,
      ).toBe("blocking");
      expect(
        evaluate({ bookings: [at("2027-04-01T15:35:00")] })[0]?.severity,
      ).toBe("warning");
      expect(
        evaluate({ bookings: [at("2027-04-01T15:49:59")] })[0]?.severity,
      ).toBe("warning");
      expect(evaluate({ bookings: [at("2027-04-01T15:50:00")] })).toEqual([]);
    });

    it("never shows more minutes than the bucket allows", () => {
      const departure = "2027-04-01T15:34:59";
      const booking = transport("b", "flight", [
        [
          ["2027-04-01T10:50", PARIS],
          ["2027-04-01T14:50:00", HELSINKI],
        ],
        [
          [departure, HELSINKI],
          ["2027-04-02T12:55", TOKYO],
        ],
      ]);

      expect(evaluate({ bookings: [booking] })[0]?.message).toContain(
        "Connection of 44 minutes",
      );
    });
  });

  describe("time zones, midnight and daylight saving", () => {
    it("computes the gap in UTC even when the two ends read in different zones", () => {
      // Arrives 14:50 in Helsinki (11:50Z); the next leg is recorded in Paris
      // at 13:25 (11:25Z), a data inconsistency. The wall clocks differ by 85
      // minutes, the instants by 25: only UTC gives the real answer.
      const odd = transport("odd", "flight", [
        [
          ["2027-04-01T10:50", PARIS],
          ["2027-04-01T14:50", HELSINKI],
        ],
        [
          ["2027-04-01T13:25", PARIS],
          ["2027-04-02T12:55", TOKYO],
        ],
      ]);

      const [violation] = evaluate({ bookings: [odd] });

      expect(violation?.severity).toBe("blocking");
      expect(violation?.message).toContain("25 minutes before leg 1 arrives");
    });

    it("measures a connection across midnight", () => {
      const booking = transport("night", "flight", [
        [
          ["2027-04-01T20:00", PARIS],
          ["2027-04-01T23:50", HELSINKI],
        ],
        [
          ["2027-04-02T00:30", HELSINKI],
          ["2027-04-02T10:00", TOKYO],
        ],
      ]);

      const [violation] = evaluate({ bookings: [booking] });

      expect(violation?.severity).toBe("blocking");
      expect(violation?.message).toContain("Connection of 40 minutes");
      expect(violation?.message).toContain("arrives 2027-04-01 23:50");
      expect(violation?.message).toContain("departs 2027-04-02 00:30");
    });

    it("uses real elapsed time on the spring-forward day", () => {
      // Europe/Paris skips 02:00-03:00 on 2027-03-28: 01:50 → 03:20 on the wall
      // clock is 90 minutes, but only 30 minutes pass.
      const booking = transport("dst", "train", [
        [
          ["2027-03-28T00:30", "Europe/London"],
          ["2027-03-28T01:50", PARIS],
        ],
        [
          ["2027-03-28T03:20", PARIS],
          ["2027-03-28T05:00", "Europe/Brussels"],
        ],
      ]);

      const [violation] = evaluate({ bookings: [booking] });

      expect(violation?.severity).toBe("blocking");
      expect(violation?.message).toContain("Connection of 30 minutes");
    });

    it("uses real elapsed time on the fall-back day, even when the wall clock runs backwards", () => {
      // Europe/Paris repeats 02:00-03:00 on 2027-10-31. Arriving at 02:50 CEST
      // and leaving at 02:10 CET is 20 minutes later, though 02:10 < 02:50.
      const booking = transport("dst-back", "train", [
        [
          ["2027-10-31T00:30:00+02:00", "Europe/London"],
          ["2027-10-31T02:50:00+02:00", PARIS],
        ],
        [
          ["2027-10-31T02:10:00+01:00", PARIS],
          ["2027-10-31T04:00:00+01:00", "Europe/Brussels"],
        ],
      ]);

      const [violation] = evaluate({ bookings: [booking] });

      expect(violation?.severity).toBe("blocking");
      expect(violation?.message).toContain("Connection of 20 minutes");
    });

    it("does not call a long wall-clock gap short or a long real gap risky", () => {
      // 01:50 CET → 03:50 CEST is 2 h 00 min of wall clock but 1 h 00 min real:
      // exactly the 60-minute boundary, so fine.
      const booking = transport("dst-ok", "train", [
        [
          ["2027-03-28T00:30", "Europe/London"],
          ["2027-03-28T01:50", PARIS],
        ],
        [
          ["2027-03-28T03:50", PARIS],
          ["2027-03-28T05:30", "Europe/Brussels"],
        ],
      ]);

      expect(evaluate({ bookings: [booking] })).toEqual([]);
    });
  });

  describe("what is compared", () => {
    it("never compares two unrelated bookings, however close they are", () => {
      const arriving = transport("arriving", "flight", [
        [
          ["2027-04-01T10:50", PARIS],
          ["2027-04-01T14:50", HELSINKI],
        ],
      ]);
      const leaving = transport("leaving", "flight", [
        [
          ["2027-04-01T15:00", HELSINKI],
          ["2027-04-02T12:55", TOKYO],
        ],
      ]);

      expect(evaluate({ bookings: [arriving, leaving] })).toEqual([]);
    });

    it("ignores a single-leg booking", () => {
      expect(
        evaluate({
          bookings: [
            transport("one", "flight", [
              [
                ["2027-04-01T10:50", PARIS],
                ["2027-04-01T14:50", HELSINKI],
              ],
            ]),
          ],
        }),
      ).toEqual([]);
    });

    it("judges each connection of a three-leg booking on its own", () => {
      const booking = transport("three", "flight", [
        [
          ["2027-04-01T08:00", PARIS],
          ["2027-04-01T10:00", "Europe/Berlin"],
        ],
        [
          ["2027-04-01T10:30", "Europe/Berlin"],
          ["2027-04-01T12:30", "Europe/Istanbul"],
        ],
        [
          ["2027-04-01T14:30", "Europe/Istanbul"],
          ["2027-04-02T05:00", TOKYO],
        ],
      ]);

      const violations = evaluate({ bookings: [booking] });

      expect(violations).toHaveLength(1);
      expect(violations[0]?.message).toContain("legs 1 and 2");
    });

    it("takes the legs in departure order", () => {
      const legs: LegMoments[] = [
        [
          ["2027-04-01T15:25", HELSINKI],
          ["2027-04-02T12:55", TOKYO],
        ],
        [
          ["2027-04-01T10:50", PARIS],
          ["2027-04-01T14:50", HELSINKI],
        ],
      ];

      const violations = evaluate({
        bookings: [transport("shuffled", "flight", legs)],
      });

      expect(violations).toHaveLength(1);
      expect(violations[0]?.message).toContain("Connection of 35 minutes");
    });

    it("skips a leg with no recorded arrival: no duration is invented", () => {
      const booking = transport("open", "flight", [
        [["2027-04-01T10:50", PARIS], null],
        [
          ["2027-04-01T15:25", HELSINKI],
          ["2027-04-02T12:55", TOKYO],
        ],
      ]);

      expect(evaluate({ bookings: [booking] })).toEqual([]);
    });

    it("ignores a booking with no legs", () => {
      expect(
        evaluate({
          bookings: [
            transport(
              "opaque",
              "flight",
              [
                [
                  ["2027-04-01T10:50", PARIS],
                  ["2027-04-02T12:55", TOKYO],
                ],
              ],
              { legs: [] },
            ),
          ],
        }),
      ).toEqual([]);
    });

    it("reads any multi-leg transport kind, not only flights", () => {
      const train = transport("train", "train", [
        [
          ["2027-04-01T08:00", PARIS],
          ["2027-04-01T10:00", "Europe/Berlin"],
        ],
        [
          ["2027-04-01T10:30", "Europe/Berlin"],
          ["2027-04-01T12:00", "Europe/Prague"],
        ],
      ]);

      expect(evaluate({ bookings: [train] })).toHaveLength(1);
    });

    it("ignores a cancelled booking and counts a pending one", () => {
      expect(
        evaluate({ bookings: [viaHelsinki(35, { status: "cancelled" })] }),
      ).toEqual([]);
      expect(
        evaluate({ bookings: [viaHelsinki(35, { status: "pending" })] }),
      ).toHaveLength(1);
    });

    it("reports a next leg that departs before the previous one arrives as blocking", () => {
      const [before] = evaluate({ bookings: [viaHelsinki(-10)] });
      const [same] = evaluate({ bookings: [viaHelsinki(0)] });

      expect(before?.severity).toBe("blocking");
      expect(before?.message).toBe(
        'Leg 2 of "Paris to Tokyo via Helsinki" departs 2027-04-01 14:40 (Europe/Helsinki), 10 minutes before leg 1 arrives (2027-04-01 14:50 (Europe/Helsinki)): there is no time to connect.',
      );
      expect(same?.severity).toBe("blocking");
      expect(same?.message).toContain("at the very moment leg 1 arrives");
    });
  });

  describe("trip status", () => {
    it.each(["past", "cancelled"] as const)(
      "does not evaluate a %s trip",
      (status) => {
        expect(
          evaluate({
            trip: buildTrip({ status }),
            bookings: [viaHelsinki(35)],
          }),
        ).toEqual([]);
      },
    );

    it.each(["draft", "planned", "ongoing"] as const)(
      "evaluates a %s trip",
      (status) => {
        expect(
          evaluate({
            trip: buildTrip({ status }),
            bookings: [viaHelsinki(35)],
          }),
        ).toHaveLength(1);
      },
    );
  });

  describe("travelers", () => {
    it("lists the travelers recorded on the two legs, sorted and unique", () => {
      const legs: LegMoments[] = [
        [
          ["2027-04-01T10:50", PARIS],
          ["2027-04-01T14:50", HELSINKI],
          ["traveler-b", "traveler-a"],
        ],
        [
          ["2027-04-01T15:25", HELSINKI],
          ["2027-04-02T12:55", TOKYO],
          ["traveler-a", "traveler-c"],
        ],
      ];

      const [violation] = evaluate({
        bookings: [transport("b", "flight", legs)],
      });

      expect(violation?.affectedTravelers).toEqual([
        "traveler-a",
        "traveler-b",
        "traveler-c",
      ]);
    });

    it("falls back to the booking's travelers when the legs record none", () => {
      const [violation] = evaluate({
        bookings: [
          viaHelsinki(35, { travelerIds: ["traveler-z", "traveler-y"] }),
        ],
        participants: [accepted("someone-else")],
      });

      expect(violation?.affectedTravelers).toEqual([
        "traveler-y",
        "traveler-z",
      ]);
    });

    it("lists nobody when no traveler is recorded anywhere", () => {
      const [violation] = evaluate({
        bookings: [viaHelsinki(35)],
        participants: [accepted("traveler-1")],
      });

      expect(violation?.affectedTravelers).toEqual([]);
    });
  });

  it("is deterministic and independent of booking order", () => {
    const bookings = [
      viaHelsinki(35),
      transport("other", "flight", [
        [
          ["2027-04-05T08:00", PARIS],
          ["2027-04-05T10:00", "Europe/Berlin"],
        ],
        [
          ["2027-04-05T10:50", "Europe/Berlin"],
          ["2027-04-05T13:00", "Europe/Rome"],
        ],
      ]),
    ];

    expect(evaluate({ bookings })).toEqual(evaluate({ bookings }));
    // The rule lists violations in booking order; the engine sorts them.
    const messages = (list: EvaluationBooking[]) =>
      evaluate({ bookings: list })
        .map((violation) => violation.message)
        .sort();

    expect(messages([...bookings].reverse())).toEqual(messages(bookings));
    expect(evaluate({ bookings })).toHaveLength(2);
  });
});
