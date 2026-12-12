import { createInstant } from "../../time";
import type {
  EvaluationBooking,
  EvaluationBookingKind,
  EvaluationEndpoint,
  EvaluationLeg,
  EvaluationParticipant,
  EvaluationTrip,
  TripContext,
} from "../context";

/*
 * Test-only builders for engine contexts. Excluded from the production build
 * (see tsconfig.build.json); nothing outside `*.test.ts` files imports them.
 */

/** A wall-clock time in a zone: `["2027-03-12T15:00", "Asia/Tokyo"]`. */
export type Moment = readonly [local: string, ianaZone: string];

export const TOKYO = "Asia/Tokyo";
export const PARIS = "Europe/Paris";

export function endpoint(
  [local, ianaZone]: Moment,
  placeId: string | null = null,
): EvaluationEndpoint {
  return { at: createInstant({ local, ianaZone }), placeId };
}

export function buildTrip(
  overrides: Partial<EvaluationTrip> = {},
): EvaluationTrip {
  return {
    id: "trip-1",
    destinationCity: "Tokyo",
    placeId: null,
    ianaZone: TOKYO,
    startDate: "2027-03-10",
    endDate: "2027-03-17",
    status: "planned",
    ...overrides,
  };
}

export function accepted(travelerId: string): EvaluationParticipant {
  return { travelerId, inviteStatus: "accepted" };
}

export function buildContext(
  overrides: Partial<TripContext> = {},
): TripContext {
  return {
    now: createInstant({ local: "2027-01-01T09:00", ianaZone: "UTC" }),
    trip: buildTrip(),
    bookings: [],
    participants: [accepted("traveler-1")],
    ...overrides,
  };
}

/** A lodging stay: check-in and check-out as wall-clock moments. */
export function lodging(
  id: string,
  checkIn: Moment,
  checkOut: Moment | null,
  overrides: Partial<EvaluationBooking> = {},
): EvaluationBooking {
  return {
    id,
    kind: "lodging",
    status: "confirmed",
    title: `Lodging ${id}`,
    start: endpoint(checkIn),
    end: checkOut === null ? null : endpoint(checkOut),
    legs: [],
    travelerIds: [],
    ...overrides,
  };
}

/**
 * One movement: where/when it leaves and, when known, where/when it arrives,
 * optionally with the travelers recorded on this leg alone.
 */
export type LegMoments = readonly [
  departure: Moment,
  arrival: Moment | null,
  travelerIds?: readonly string[],
];

export function leg([
  departure,
  arrival,
  travelerIds,
]: LegMoments): EvaluationLeg {
  return {
    departure: endpoint(departure),
    arrival: arrival === null ? null : endpoint(arrival),
    ...(travelerIds === undefined ? {} : { travelerIds }),
  };
}

/**
 * A transport booking made of one or more legs. Its own start and end are the
 * first departure and the last arrival, like the stored booking columns.
 */
export function transport(
  id: string,
  kind: EvaluationBookingKind,
  legs: readonly LegMoments[],
  overrides: Partial<EvaluationBooking> = {},
): EvaluationBooking {
  const first = legs[0];
  const last = legs[legs.length - 1];

  if (first === undefined || last === undefined) {
    throw new Error("transport() needs at least one leg; override `legs`");
  }

  return {
    id,
    kind,
    status: "confirmed",
    title: `Transport ${id}`,
    start: endpoint(first[0]),
    end: last[1] === null ? null : endpoint(last[1]),
    legs: legs.map(leg),
    travelerIds: [],
    ...overrides,
  };
}

/** A booking that is neither lodging nor transport, at one moment. */
export function activity(
  id: string,
  at: Moment,
  overrides: Partial<EvaluationBooking> = {},
): EvaluationBooking {
  return {
    id,
    kind: "activity",
    status: "confirmed",
    title: `Activity ${id}`,
    start: endpoint(at),
    end: null,
    legs: [],
    travelerIds: [],
    ...overrides,
  };
}

/**
 * A complete 2027-03-10 → 2027-03-17 Tokyo trip, no gaps: an overnight outbound
 * flight, two lodging stays that meet on the 14th, and a same-day return. Tests
 * start from it and break exactly one thing.
 */
export function coveredTokyoBookings(): EvaluationBooking[] {
  return [
    transport("flight-out", "flight", [
      [
        ["2027-03-10T22:30", PARIS],
        ["2027-03-11T17:30", TOKYO],
      ],
    ]),
    lodging(
      "hotel-a",
      ["2027-03-11T18:00", TOKYO],
      ["2027-03-14T11:00", TOKYO],
    ),
    lodging(
      "hotel-b",
      ["2027-03-14T15:00", TOKYO],
      ["2027-03-17T10:00", TOKYO],
    ),
    transport("flight-back", "flight", [
      [
        ["2027-03-17T12:00", TOKYO],
        ["2027-03-17T18:00", PARIS],
      ],
    ]),
  ];
}

export const LONDON = "Europe/London";
export const BERLIN = "Europe/Berlin";
export const ROME = "Europe/Rome";

/**
 * A Paris trip over the 2027-03-28 clock change on which all six rules fire:
 * a London → Berlin → Rome flight with a 35-minute connection (touching neither
 * end of Paris, so no way in or out), a tour and a lunch that overlap for the
 * same traveler, and no lodging.
 */
export function everyRuleFiresContext(): TripContext {
  return buildContext({
    trip: buildTrip({
      ianaZone: PARIS,
      destinationCity: "Paris",
      startDate: "2027-03-26",
      endDate: "2027-03-30",
    }),
    bookings: [
      transport(
        "flight",
        "flight",
        [
          [
            ["2027-03-26T08:00", LONDON],
            ["2027-03-26T10:30", BERLIN],
          ],
          [
            ["2027-03-26T11:05", BERLIN],
            ["2027-03-26T13:00", ROME],
          ],
        ],
        { travelerIds: ["traveler-1"] },
      ),
      activity("tour", ["2027-03-27T10:00", PARIS], {
        end: endpoint(["2027-03-27T12:00", PARIS]),
        travelerIds: ["traveler-1"],
      }),
      activity("lunch", ["2027-03-27T11:00", PARIS], {
        kind: "restaurant",
        end: endpoint(["2027-03-27T12:30", PARIS]),
        travelerIds: ["traveler-1"],
      }),
    ],
  });
}
