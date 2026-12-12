import { describe, expect, it } from "vitest";
import type { EvaluationBooking } from "../context";
import {
  activity,
  buildContext,
  buildTrip,
  lodging,
  PARIS,
  TOKYO,
  transport,
} from "../testing/context-builder";
import { assessTransport } from "./transport-evidence";

const SEOUL = "Asia/Seoul";
const LONDON = "Europe/London";

// Trip: Tokyo, 2027-03-10 → 2027-03-17.
// Outbound window: legs arriving on or before 2027-03-11.
// Return window: legs departing on or after 2027-03-16.

function outbound(id = "out"): EvaluationBooking {
  return transport(id, "flight", [
    [
      ["2027-03-10T22:30", PARIS],
      ["2027-03-11T17:30", TOKYO],
    ],
  ]);
}

function back(id = "back"): EvaluationBooking {
  return transport(id, "flight", [
    [
      ["2027-03-17T12:00", TOKYO],
      ["2027-03-17T18:00", PARIS],
    ],
  ]);
}

function assess(bookings: EvaluationBooking[]) {
  return assessTransport(buildContext({ bookings }));
}

describe("assessTransport", () => {
  describe("no transport to judge", () => {
    it("is undecided for an empty trip", () => {
      expect(assess([])).toEqual({
        outbound: "undecided",
        return: "undecided",
        bookingIds: [],
      });
    });

    it("is undecided when only lodging and activities are booked", () => {
      expect(
        assess([
          lodging(
            "hotel",
            ["2027-03-10T15:00", TOKYO],
            ["2027-03-17T10:00", TOKYO],
          ),
          activity("tour", ["2027-03-12T10:00", TOKYO]),
        ]),
      ).toMatchObject({ outbound: "undecided", return: "undecided" });
    });

    it("is undecided when only a local transfer and a car rental are booked", () => {
      const evidence = assess([
        transport("shuttle", "transfer", [
          [
            ["2027-03-10T09:00", TOKYO],
            ["2027-03-10T10:00", TOKYO],
          ],
        ]),
        activity("car", ["2027-03-10T12:00", TOKYO], { kind: "car-rental" }),
      ]);

      expect(evidence).toEqual({
        outbound: "undecided",
        return: "undecided",
        bookingIds: [],
      });
    });

    it("is undecided when every transport booking is cancelled", () => {
      const evidence = assess([
        { ...outbound(), status: "cancelled" },
        { ...back(), status: "cancelled" },
      ]);

      expect(evidence).toMatchObject({
        outbound: "undecided",
        return: "undecided",
        bookingIds: [],
      });
    });
  });

  describe("crossing legs", () => {
    it("finds the outbound but no return when only the way in is booked", () => {
      expect(assess([outbound()])).toEqual({
        outbound: "present",
        return: "absent",
        bookingIds: ["out"],
      });
    });

    it("finds the return but no outbound when only the way back is booked", () => {
      expect(assess([back()])).toEqual({
        outbound: "absent",
        return: "present",
        bookingIds: ["back"],
      });
    });

    it("finds both when both are booked", () => {
      expect(assess([outbound(), back()])).toMatchObject({
        outbound: "present",
        return: "present",
      });
    });

    it("reads one round-trip flight booking as a way in and a way out", () => {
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

      expect(assess([roundTrip])).toEqual({
        outbound: "present",
        return: "present",
        bookingIds: ["round-trip"],
      });
    });

    it("finds the way in at the last leg of a multi-leg itinerary", () => {
      const viaHelsinki = transport("via-helsinki", "flight", [
        [
          ["2027-03-10T10:00", PARIS],
          ["2027-03-10T14:00", "Europe/Helsinki"],
        ],
        [
          ["2027-03-10T17:00", "Europe/Helsinki"],
          ["2027-03-11T09:00", TOKYO],
        ],
      ]);

      expect(assess([viaHelsinki])).toMatchObject({
        outbound: "present",
        return: "absent",
      });
    });

    it("counts trains, buses and ferries like flights", () => {
      for (const kind of ["train", "bus", "ferry"] as const) {
        const way = transport("way", kind, [
          [
            ["2027-03-10T08:00", SEOUL],
            ["2027-03-10T20:00", TOKYO],
          ],
        ]);

        expect(assess([way]).outbound, kind).toBe("present");
      }
    });

    it("counts pending bookings", () => {
      expect(assess([{ ...outbound(), status: "pending" }]).outbound).toBe(
        "present",
      );
    });

    it("ignores a cancelled way in but keeps a live way out", () => {
      expect(assess([{ ...outbound(), status: "cancelled" }, back()])).toEqual({
        outbound: "absent",
        return: "present",
        bookingIds: ["back"],
      });
    });

    it("does not check when a crossing leg happens", () => {
      // A way in on the 15th is odd, but timing belongs to the B rules.
      const late = transport("late", "flight", [
        [
          ["2027-03-15T10:00", PARIS],
          ["2027-03-15T20:00", TOKYO],
        ],
      ]);

      expect(assess([late]).outbound).toBe("present");
    });

    it("compares zones by name, so a same-offset neighbour still counts as a crossing", () => {
      // Seoul and Tokyo share a UTC offset but are different zones.
      const fromSeoul = transport("from-seoul", "flight", [
        [
          ["2027-03-10T08:00", SEOUL],
          ["2027-03-10T10:00", TOKYO],
        ],
      ]);

      expect(assess([fromSeoul]).outbound).toBe("present");
    });

    it("lists only non-cancelled intercity bookings, sorted by id", () => {
      const evidence = assess([
        back("zeta"),
        outbound("alpha"),
        transport("shuttle", "transfer", [
          [
            ["2027-03-11T18:00", TOKYO],
            ["2027-03-11T19:00", TOKYO],
          ],
        ]),
        { ...outbound("cancelled"), status: "cancelled" },
      ]);

      expect(evidence.bookingIds).toEqual(["alpha", "zeta"]);
    });
  });

  describe("transport that is neither way in nor way out", () => {
    it("is absent both ways when the only leg touches neither end of the zone", () => {
      const hop = transport("hop", "flight", [
        [
          ["2027-03-10T08:00", PARIS],
          ["2027-03-10T09:00", LONDON],
        ],
      ]);

      expect(assess([hop])).toEqual({
        outbound: "absent",
        return: "absent",
        bookingIds: ["hop"],
      });
    });
  });

  describe("internal legs (same zone at both ends)", () => {
    const internal = (id: string, departure: string, arrival: string) =>
      transport(id, "train", [
        [
          [departure, TOKYO],
          [arrival, TOKYO],
        ],
      ]);

    it("leaves the outbound undecided when one arrives on the first day", () => {
      // The traveler may live in the same zone and just take the train in.
      expect(
        assess([internal("in", "2027-03-10T07:00", "2027-03-10T09:00")]),
      ).toMatchObject({ outbound: "undecided", return: "absent" });
    });

    it("leaves the outbound undecided up to the day after the first day", () => {
      expect(
        assess([internal("in", "2027-03-11T07:00", "2027-03-11T09:00")])
          .outbound,
      ).toBe("undecided");
    });

    it("ignores an internal leg that arrives two days after the first day", () => {
      expect(
        assess([internal("hop", "2027-03-12T07:00", "2027-03-12T09:00")])
          .outbound,
      ).toBe("absent");
    });

    it("leaves the return undecided when one departs on the last day", () => {
      expect(
        assess([internal("out", "2027-03-17T07:00", "2027-03-17T09:00")]),
      ).toMatchObject({ outbound: "absent", return: "undecided" });
    });

    it("leaves the return undecided from the day before the last day", () => {
      expect(
        assess([internal("out", "2027-03-16T07:00", "2027-03-16T09:00")])
          .return,
      ).toBe("undecided");
    });

    it("ignores an internal leg that departs two days before the last day", () => {
      expect(
        assess([internal("hop", "2027-03-15T07:00", "2027-03-15T09:00")])
          .return,
      ).toBe("absent");
    });

    it("keeps judging the return when an ordinary mid-trip hop exists", () => {
      // Tokyo → Kyoto on the 13th is neither a way in nor a way out.
      expect(
        assess([
          outbound(),
          internal("hop", "2027-03-13T08:00", "2027-03-13T10:00"),
        ]),
      ).toMatchObject({ outbound: "present", return: "absent" });
    });

    it("never lets the same internal leg settle both ways", () => {
      expect(
        assess([internal("hop", "2027-03-13T08:00", "2027-03-13T10:00")]),
      ).toMatchObject({ outbound: "absent", return: "absent" });
    });

    it("still reports the way in as present when an internal leg is also near the start", () => {
      expect(
        assess([
          outbound(),
          internal("in", "2027-03-11T19:00", "2027-03-11T21:00"),
        ]).outbound,
      ).toBe("present");
    });

    it("reads leg dates in the leg's own zone, not in UTC", () => {
      // Arrives 2027-03-12T00:30 in Tokyo, which is still 2027-03-11 in UTC.
      // On the local calendar that is two days after the first day: outside
      // the window, so it is an ordinary hop, not an ambiguous way in.
      expect(
        assess([internal("hop", "2027-03-11T23:00", "2027-03-12T00:30")])
          .outbound,
      ).toBe("absent");
    });
  });

  describe("legs with no recorded arrival", () => {
    const open = (id: string, departure: string) =>
      transport(id, "train", [[[departure, TOKYO], null]]);

    it("leaves the outbound undecided when one departs near the first day", () => {
      expect(assess([open("o", "2027-03-10T09:00")])).toMatchObject({
        outbound: "undecided",
        return: "absent",
      });
    });

    it("leaves the return undecided when one departs near the last day", () => {
      expect(assess([open("o", "2027-03-17T09:00")])).toMatchObject({
        outbound: "absent",
        return: "undecided",
      });
    });

    it("ignores one in the middle of the trip", () => {
      expect(assess([open("o", "2027-03-13T09:00")])).toMatchObject({
        outbound: "absent",
        return: "absent",
      });
    });
  });

  describe("transport whose legs are unknown", () => {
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

    it("leaves both ways undecided on its own", () => {
      expect(assess([opaque])).toMatchObject({
        outbound: "undecided",
        return: "undecided",
      });
    });

    it("does not hide a way in that another booking proves", () => {
      expect(assess([opaque, outbound()])).toMatchObject({
        outbound: "present",
        return: "undecided",
      });
    });
  });

  describe("trips in other zones", () => {
    it("works on the local calendar of a daylight-saving zone", () => {
      // Paris trip 2027-03-24 → 2027-03-28 (clocks change on the 28th). An
      // internal train at 03:30 on the 28th departs on the last day.
      const ctx = buildContext({
        trip: buildTrip({
          ianaZone: PARIS,
          destinationCity: "Paris",
          startDate: "2027-03-24",
          endDate: "2027-03-28",
        }),
        bookings: [
          transport("late-train", "train", [
            [
              ["2027-03-28T03:30", PARIS],
              ["2027-03-28T06:30", PARIS],
            ],
          ]),
        ],
      });

      expect(assessTransport(ctx)).toMatchObject({
        outbound: "absent",
        return: "undecided",
      });
    });
  });

  describe("determinism", () => {
    it("does not depend on booking order", () => {
      const bookings = [outbound("a"), back("b")];

      expect(assess([...bookings].reverse())).toEqual(assess(bookings));
    });
  });
});
