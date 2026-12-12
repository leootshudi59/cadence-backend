import { describe, expect, it } from "vitest";
import { evaluateTrip } from "../domain/engine/evaluate";
import {
  createInstant,
  dateOnlyToStoredDate,
  localDateOf,
  localDateTimeToStoredDate,
} from "../domain/time";
import type {
  Booking,
  BookingTraveler,
  Trip,
  TripParticipant,
} from "../generated/prisma/client";
import { toTripContext } from "./trip-evaluation-context.mapper";

const NOW = createInstant({ local: "2026-11-01T09:00", ianaZone: "UTC" });

function utc(local: string) {
  return localDateTimeToStoredDate({ local, ianaZone: "UTC" });
}

function tripRow(overrides: Partial<Trip> = {}): Trip {
  return {
    id: "trip-1",
    ownerId: "owner-1",
    title: "Tokyo",
    destinationCity: "Tokyo",
    destinationCountry: "JP",
    placeId: "place-tokyo",
    ianaZone: "Asia/Tokyo",
    startDate: dateOnlyToStoredDate("2026-12-05"),
    endDate: dateOnlyToStoredDate("2026-12-12"),
    status: "PLANNED",
    budgetAmount: null,
    budgetCurrency: null,
    baseCurrency: "EUR",
    coverImageUrl: null,
    createdAt: utc("2026-11-01T00:00"),
    updatedAt: utc("2026-11-01T00:00"),
    ...overrides,
  };
}

function bookingRow(overrides: Partial<Booking> = {}): Booking {
  return {
    id: "booking-1",
    tripId: "trip-1",
    type: "ACTIVITY",
    title: "Booking",
    providerName: null,
    confirmationNumber: null,
    status: "CONFIRMED",
    startAt: utc("2026-12-06T01:00"),
    startIanaZone: "Asia/Tokyo",
    startPlaceId: null,
    endAt: utc("2026-12-06T04:00"),
    endIanaZone: "Asia/Tokyo",
    endPlaceId: null,
    details: {},
    verificationStatus: "VERIFIED",
    extractionConfidence: null,
    rawIngestionId: null,
    createdAt: utc("2026-11-01T00:00"),
    updatedAt: utc("2026-11-01T00:00"),
    ...overrides,
  };
}

function participantRow(
  overrides: Partial<TripParticipant> = {},
): TripParticipant {
  return {
    id: "participant-1",
    tripId: "trip-1",
    travelerId: "traveler-1",
    role: "OWNER",
    inviteStatus: "ACCEPTED",
    canViewDocuments: false,
    invitedAt: utc("2026-11-01T00:00"),
    respondedAt: null,
    ...overrides,
  };
}

function snapshot(
  overrides: {
    trip?: Trip;
    participants?: TripParticipant[];
    bookings?: Booking[];
    bookingTravelers?: BookingTraveler[];
  } = {},
) {
  return {
    trip: tripRow(),
    participants: [],
    bookings: [],
    bookingTravelers: [],
    ...overrides,
  };
}

/** A flight stored the way the API writes it (travelerId, not a traveler object). */
function apiFlightDetails() {
  return {
    type: "flight",
    segments: [
      {
        airlineName: "Finnair",
        carrierCode: "AY",
        flightNumber: "1572",
        departure: {
          iataCode: "CDG",
          local: "2026-12-05T10:50",
          airportName: "Charles de Gaulle",
          city: "Paris",
          ianaZone: "Europe/Paris",
        },
        arrival: {
          iataCode: "HEL",
          local: "2026-12-05T14:50",
          airportName: "Helsinki Vantaa",
          city: "Helsinki",
          ianaZone: "Europe/Helsinki",
        },
        travelers: [{ travelerId: "traveler-1", seat: "12A" }],
      },
      {
        airlineName: "Finnair",
        carrierCode: "AY",
        flightNumber: "73",
        departure: {
          iataCode: "HEL",
          local: "2026-12-05T15:25",
          airportName: "Helsinki Vantaa",
          city: "Helsinki",
          ianaZone: "Europe/Helsinki",
        },
        arrival: {
          iataCode: "NRT",
          local: "2026-12-06T12:55",
          airportName: "Narita",
          city: "Narita",
          ianaZone: "Asia/Tokyo",
        },
        travelers: [{ travelerId: "traveler-1", seat: "12A" }],
      },
    ],
  };
}

describe("toTripContext", () => {
  describe("trip", () => {
    it("maps dates to local calendar dates, the zone, the place and the status", () => {
      const { trip } = toTripContext(snapshot(), NOW);

      expect(trip).toEqual({
        id: "trip-1",
        destinationCity: "Tokyo",
        placeId: "place-tokyo",
        ianaZone: "Asia/Tokyo",
        startDate: "2026-12-05",
        endDate: "2026-12-12",
        status: "planned",
      });
    });

    it.each([
      ["DRAFT", "draft"],
      ["PLANNED", "planned"],
      ["ONGOING", "ongoing"],
      ["PAST", "past"],
      ["CANCELLED", "cancelled"],
    ] as const)("maps trip status %s to %s", (stored, expected) => {
      expect(
        toTripContext(snapshot({ trip: tripRow({ status: stored }) }), NOW).trip
          .status,
      ).toBe(expected);
    });

    it("passes the injected now through untouched", () => {
      expect(toTripContext(snapshot(), NOW).now).toBe(NOW);
    });
  });

  describe("bookings", () => {
    it.each([
      ["FLIGHT", "flight"],
      ["TRAIN", "train"],
      ["BUS", "bus"],
      ["FERRY", "ferry"],
      ["CAR_RENTAL", "car-rental"],
      ["TRANSFER", "transfer"],
      ["ACCOMMODATION", "lodging"],
      ["RESTAURANT", "restaurant"],
      ["ACTIVITY", "activity"],
      ["OTHER", "other"],
    ] as const)("maps booking type %s to kind %s", (stored, expected) => {
      const context = toTripContext(
        snapshot({ bookings: [bookingRow({ type: stored })] }),
        NOW,
      );

      expect(context.bookings[0]?.kind).toBe(expected);
    });

    it.each([
      ["CONFIRMED", "confirmed"],
      ["PENDING", "pending"],
      ["CANCELLED", "cancelled"],
    ] as const)("maps booking status %s to %s", (stored, expected) => {
      const context = toTripContext(
        snapshot({ bookings: [bookingRow({ status: stored })] }),
        NOW,
      );

      expect(context.bookings[0]?.status).toBe(expected);
    });

    it("reads each endpoint on the local calendar of its own zone", () => {
      // 2026-12-05T22:00Z is 2026-12-06 07:00 in Tokyo and 2026-12-05 23:00 in Paris.
      const booking = bookingRow({
        type: "ACCOMMODATION",
        startAt: utc("2026-12-05T22:00"),
        startIanaZone: "Asia/Tokyo",
        endAt: utc("2026-12-05T22:00"),
        endIanaZone: "Europe/Paris",
        startPlaceId: "place-a",
        endPlaceId: "place-b",
      });

      const mapped = toTripContext(snapshot({ bookings: [booking] }), NOW)
        .bookings[0];

      expect(localDateOf(mapped!.start.at)).toBe("2026-12-06");
      expect(mapped!.start.at.zoneName).toBe("Asia/Tokyo");
      expect(mapped!.start.placeId).toBe("place-a");
      expect(localDateOf(mapped!.end!.at)).toBe("2026-12-05");
      expect(mapped!.end!.at.zoneName).toBe("Europe/Paris");
      expect(mapped!.end!.placeId).toBe("place-b");
    });

    it("falls back to the start zone when the end zone is missing", () => {
      const booking = bookingRow({
        endIanaZone: null,
        startIanaZone: "Asia/Tokyo",
      });

      expect(
        toTripContext(snapshot({ bookings: [booking] }), NOW).bookings[0]?.end
          ?.at.zoneName,
      ).toBe("Asia/Tokyo");
    });

    it("keeps a booking with no end as an open booking", () => {
      const booking = bookingRow({ endAt: null, endIanaZone: null });

      expect(
        toTripContext(snapshot({ bookings: [booking] }), NOW).bookings[0]?.end,
      ).toBeNull();
    });

    it("groups booking travelers per booking, sorted, and gives none an empty list", () => {
      const assignment = (
        bookingId: string,
        travelerId: string,
      ): BookingTraveler => ({
        id: `${bookingId}-${travelerId}`,
        bookingId,
        travelerId,
        seat: null,
        ticketNumber: null,
      });

      const context = toTripContext(
        snapshot({
          bookings: [
            bookingRow({ id: "b-1" }),
            bookingRow({ id: "b-2" }),
            bookingRow({ id: "b-3" }),
          ],
          bookingTravelers: [
            assignment("b-1", "traveler-z"),
            assignment("b-2", "traveler-a"),
            assignment("b-1", "traveler-a"),
          ],
        }),
        NOW,
      );

      expect(context.bookings.map((booking) => booking.travelerIds)).toEqual([
        ["traveler-a", "traveler-z"],
        ["traveler-a"],
        [],
      ]);
    });
  });

  describe("legs", () => {
    it("reads a multi-segment flight leg by leg, each end in its own airport zone", () => {
      const booking = bookingRow({
        type: "FLIGHT",
        startAt: utc("2026-12-05T08:50"),
        startIanaZone: "Europe/Paris",
        startPlaceId: "place-cdg",
        endAt: utc("2026-12-06T03:55"),
        endIanaZone: "Asia/Tokyo",
        endPlaceId: "place-nrt",
        details: apiFlightDetails(),
      });

      const legs = toTripContext(snapshot({ bookings: [booking] }), NOW)
        .bookings[0]?.legs;

      expect(
        legs?.map((leg) => [
          leg.departure.at.zoneName,
          localDateOf(leg.departure.at),
          leg.arrival?.at.zoneName,
          leg.arrival === null ? null : localDateOf(leg.arrival.at),
        ]),
      ).toEqual([
        ["Europe/Paris", "2026-12-05", "Europe/Helsinki", "2026-12-05"],
        ["Europe/Helsinki", "2026-12-05", "Asia/Tokyo", "2026-12-06"],
      ]);
      // Only the booking's own first departure and last arrival have places.
      expect(legs?.map((leg) => leg.departure.placeId)).toEqual([
        "place-cdg",
        null,
      ]);
      expect(legs?.map((leg) => leg.arrival?.placeId)).toEqual([
        null,
        "place-nrt",
      ]);
    });

    it("reads a round-trip flight as its two crossings, not one span", () => {
      const details = apiFlightDetails();
      details.segments = [
        details.segments[1]!,
        {
          ...details.segments[0]!,
          departure: {
            ...details.segments[0]!.departure,
            iataCode: "NRT",
            local: "2026-12-12T17:50",
            ianaZone: "Asia/Tokyo",
          },
          arrival: {
            ...details.segments[0]!.arrival,
            iataCode: "CDG",
            local: "2026-12-12T22:20",
            ianaZone: "Europe/Paris",
          },
        },
      ];

      const legs = toTripContext(
        snapshot({
          bookings: [bookingRow({ type: "FLIGHT", details })],
        }),
        NOW,
      ).bookings[0]?.legs;

      expect(legs).toHaveLength(2);
      expect(legs?.[1]?.departure.at.zoneName).toBe("Asia/Tokyo");
      expect(legs?.[1]?.arrival?.at.zoneName).toBe("Europe/Paris");
    });

    it("still reads a flight stored with the web's embedded traveler objects", () => {
      // The hostile seed predates the API and keeps `traveler: { id, name }`.
      const details = apiFlightDetails();
      details.segments = details.segments.map((segment) => ({
        ...segment,
        travelers: [
          {
            traveler: { id: "trav_1", name: "Leo", handle: "leo" },
            seat: "14C",
          },
        ],
      })) as unknown as typeof details.segments;

      const legs = toTripContext(
        snapshot({ bookings: [bookingRow({ type: "FLIGHT", details })] }),
        NOW,
      ).bookings[0]?.legs;

      expect(legs).toHaveLength(2);
    });

    it("reads the travelers recorded on each flight segment into its leg", () => {
      const details = apiFlightDetails();
      details.segments[0]!.travelers = [
        { travelerId: "traveler-b", seat: "12A" },
        { travelerId: "traveler-a", seat: "12B" },
        { travelerId: "traveler-a", seat: "12B" },
      ];
      details.segments[1]!.travelers = [
        { travelerId: "traveler-a", seat: "12B" },
      ];

      const legs = toTripContext(
        snapshot({ bookings: [bookingRow({ type: "FLIGHT", details })] }),
        NOW,
      ).bookings[0]?.legs;

      expect(legs?.map((leg) => leg.travelerIds)).toEqual([
        ["traveler-a", "traveler-b"],
        ["traveler-a"],
      ]);
    });

    it("leaves a leg's travelers out when its segment records none, so the booking's apply", () => {
      const withNone = apiFlightDetails();
      withNone.segments[0]!.travelers = [];
      // the seed's embedded `traveler` objects carry no travelerId
      const seedShaped = apiFlightDetails();
      seedShaped.segments[1]!.travelers = [
        { traveler: { id: "trav_1", name: "Leo" }, seat: "14C" },
      ] as unknown as (typeof seedShaped.segments)[number]["travelers"];

      const first = toTripContext(
        snapshot({
          bookings: [bookingRow({ type: "FLIGHT", details: withNone })],
        }),
        NOW,
      ).bookings[0]?.legs;
      const second = toTripContext(
        snapshot({
          bookings: [bookingRow({ type: "FLIGHT", details: seedShaped })],
        }),
        NOW,
      ).bookings[0]?.legs;

      expect(first?.[0]).not.toHaveProperty("travelerIds");
      expect(first?.[1]?.travelerIds).toEqual(["traveler-1"]);
      expect(second?.[1]).not.toHaveProperty("travelerIds");
    });

    it("ignores a null traveler id and survives an unreadable travelers field", () => {
      const details = apiFlightDetails();
      details.segments[0]!.travelers = [
        { travelerId: null, seat: "12A" },
      ] as unknown as (typeof details.segments)[number]["travelers"];
      (details.segments[1] as { travelers: unknown }).travelers = "not a list";

      const legs = toTripContext(
        snapshot({ bookings: [bookingRow({ type: "FLIGHT", details })] }),
        NOW,
      ).bookings[0]?.legs;

      expect(legs).toHaveLength(2);
      expect(legs?.[0]).not.toHaveProperty("travelerIds");
      expect(legs?.[1]).not.toHaveProperty("travelerIds");
    });

    it.each(["TRAIN", "BUS", "FERRY", "TRANSFER"] as const)(
      "gives a %s one leg from its start to its end",
      (type) => {
        const legs = toTripContext(
          snapshot({ bookings: [bookingRow({ type })] }),
          NOW,
        ).bookings[0]?.legs;

        expect(legs).toHaveLength(1);
        expect(legs?.[0]?.arrival?.at.toMillis()).toBe(
          utc("2026-12-06T04:00").getTime(),
        );
      },
    );

    it("leaves the arrival of a one-ended transport open", () => {
      const legs = toTripContext(
        snapshot({
          bookings: [
            bookingRow({ type: "TRAIN", endAt: null, endIanaZone: null }),
          ],
        }),
        NOW,
      ).bookings[0]?.legs;

      expect(legs).toHaveLength(1);
      expect(legs?.[0]?.arrival).toBeNull();
    });

    it.each([
      "ACCOMMODATION",
      "RESTAURANT",
      "ACTIVITY",
      "CAR_RENTAL",
      "OTHER",
    ] as const)("gives a %s no legs", (type) => {
      expect(
        toTripContext(snapshot({ bookings: [bookingRow({ type })] }), NOW)
          .bookings[0]?.legs,
      ).toEqual([]);
    });

    it.each([
      ["an empty object", {}],
      ["a flight with no segments", { type: "flight", segments: [] }],
      ["a different type", { type: "train" }],
      [
        "a segment with an unknown zone",
        {
          type: "flight",
          segments: [
            {
              departure: {
                local: "2026-12-05T10:00",
                ianaZone: "Mars/Olympus",
              },
              arrival: { local: "2026-12-05T12:00", ianaZone: "Asia/Tokyo" },
            },
          ],
        },
      ],
    ])(
      "gives a flight with %s no legs instead of failing",
      (_label, details) => {
        const mapped = toTripContext(
          snapshot({ bookings: [bookingRow({ type: "FLIGHT", details })] }),
          NOW,
        ).bookings[0];

        expect(mapped?.legs).toEqual([]);
      },
    );
  });

  describe("participants", () => {
    it.each([
      ["PENDING", "pending"],
      ["ACCEPTED", "accepted"],
      ["DECLINED", "declined"],
    ] as const)("maps invite status %s to %s", (stored, expected) => {
      const { participants } = toTripContext(
        snapshot({ participants: [participantRow({ inviteStatus: stored })] }),
        NOW,
      );

      expect(participants).toEqual([
        { travelerId: "traveler-1", inviteStatus: expected },
      ]);
    });
  });

  describe("hostile Tokyo seed shape, end to end through the engine", () => {
    // Mirrors prisma/seed.ts: an overnight outbound, a transfer, two stays with
    // a one-night gap on 2026-12-09, a night-train hop, and the way back.
    const flightSeed = (
      segments: {
        from: string;
        fromLocal: string;
        fromZone: string;
        to: string;
        toLocal: string;
        toZone: string;
      }[],
    ) => ({
      type: "flight",
      segments: segments.map((segment) => ({
        airlineName: "Finnair",
        carrierCode: "AY",
        flightNumber: "73",
        departure: {
          iataCode: segment.from,
          local: segment.fromLocal,
          ianaZone: segment.fromZone,
        },
        arrival: {
          iataCode: segment.to,
          local: segment.toLocal,
          ianaZone: segment.toZone,
        },
        travelers: [{ traveler: { id: "trav_1", name: "Leo", handle: "leo" } }],
      })),
    });

    const bookings: Booking[] = [
      bookingRow({
        id: "outbound",
        type: "FLIGHT",
        title: "AY1234/AY73 Paris to Tokyo via Helsinki",
        startAt: utc("2026-12-05T08:15"),
        startIanaZone: "Europe/Paris",
        endAt: utc("2026-12-05T22:15"),
        endIanaZone: "Asia/Tokyo",
        details: flightSeed([
          {
            from: "CDG",
            fromLocal: "2026-12-05T09:15:00",
            fromZone: "Europe/Paris",
            to: "HEL",
            toLocal: "2026-12-05T13:40:00",
            toZone: "Europe/Helsinki",
          },
          {
            from: "HEL",
            fromLocal: "2026-12-05T14:15:00",
            fromZone: "Europe/Helsinki",
            to: "NRT",
            toLocal: "2026-12-06T07:15:00",
            toZone: "Asia/Tokyo",
          },
        ]),
      }),
      bookingRow({
        id: "transfer",
        type: "TRANSFER",
        startAt: utc("2026-12-05T23:15"),
        endAt: utc("2026-12-06T00:35"),
      }),
      bookingRow({
        id: "lodging-1",
        type: "ACCOMMODATION",
        startAt: utc("2026-12-06T06:00"),
        endAt: utc("2026-12-09T02:00"),
      }),
      bookingRow({
        id: "night-train",
        type: "TRAIN",
        startAt: utc("2026-12-08T15:30"),
        endAt: utc("2026-12-08T16:00"),
      }),
      bookingRow({
        id: "lodging-2",
        type: "ACCOMMODATION",
        startAt: utc("2026-12-10T06:00"),
        endAt: utc("2026-12-12T02:00"),
      }),
      bookingRow({
        id: "return",
        type: "FLIGHT",
        startAt: utc("2026-12-12T08:50"),
        endAt: utc("2026-12-12T21:20"),
        endIanaZone: "Europe/Paris",
        details: flightSeed([
          {
            from: "NRT",
            fromLocal: "2026-12-12T17:50:00",
            fromZone: "Asia/Tokyo",
            to: "CDG",
            toLocal: "2026-12-12T22:20:00",
            toZone: "Europe/Paris",
          },
        ]),
      }),
    ];

    it("finds exactly the two seeded problems: the 35-minute Helsinki connection and the 9 December gap", () => {
      const context = toTripContext(
        snapshot({
          participants: [participantRow()],
          bookings,
        }),
        NOW,
      );

      expect(evaluateTrip(context)).toEqual([
        {
          ruleId: "B.CONNECTION_TOO_SHORT",
          severity: "blocking",
          message:
            'Connection of 35 minutes between legs 1 and 2 of "AY1234/AY73 Paris to Tokyo via Helsinki": arrives 2026-12-05 13:40 (Europe/Helsinki), departs 2026-12-05 14:15 (Europe/Helsinki). Under 45 minutes is treated as infeasible and under 60 as risky.',
          // the seed's flight JSON records no traveler id, and the test has no
          // booking-traveler rows: nobody is invented
          affectedTravelers: [],
          relatedBookingIds: ["outbound"],
          suggestion:
            "Allow at least 60 minutes between the two legs, or rebook so the connection is longer.",
          anchor: {
            kind: "instant",
            at: "2026-12-05T11:40:00.000Z",
            ianaZone: "Europe/Helsinki",
          },
        },
        expect.objectContaining({
          ruleId: "A.NIGHT_WITHOUT_LODGING",
          severity: "warning",
          affectedTravelers: ["traveler-1"],
          relatedBookingIds: ["lodging-1", "lodging-2"],
          anchor: {
            kind: "date-range",
            from: "2026-12-09",
            to: "2026-12-09",
          },
        }),
      ]);
    });

    it("reports a missing return once the way back is cancelled", () => {
      const context = toTripContext(
        snapshot({
          bookings: bookings.map((booking) =>
            booking.id === "return"
              ? { ...booking, status: "CANCELLED" as const }
              : booking,
          ),
        }),
        NOW,
      );

      expect(
        evaluateTrip(context).map((violation) => violation.ruleId),
      ).toEqual([
        "B.CONNECTION_TOO_SHORT",
        "A.NIGHT_WITHOUT_LODGING",
        "A.MISSING_RETURN",
      ]);
    });
  });
});
