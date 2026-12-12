import { z } from "zod";
import type {
  EvaluationBooking,
  EvaluationBookingKind,
  EvaluationBookingStatus,
  EvaluationEndpoint,
  EvaluationInviteStatus,
  EvaluationLeg,
  EvaluationTripStatus,
  TripContext,
} from "../domain/engine/context";
import {
  createInstant,
  instantFromStoredDate,
  storedDateToDateOnly,
  type Instant,
} from "../domain/time";
import { localDateTimeSchema } from "../dtos/common";
import type {
  Booking,
  BookingTraveler,
  Trip,
  TripParticipant,
} from "../generated/prisma/client";
import type {
  BookingStatus as PrismaBookingStatus,
  BookingType as PrismaBookingType,
  InviteStatus as PrismaInviteStatus,
  TripStatus as PrismaTripStatus,
} from "../generated/prisma";

/** The rows one trip's evaluation reads, exactly as the repositories return them. */
export interface TripEvaluationSnapshot {
  trip: Trip;
  participants: readonly TripParticipant[];
  bookings: readonly Booking[];
  bookingTravelers: readonly BookingTraveler[];
}

const TRIP_STATUS: Record<PrismaTripStatus, EvaluationTripStatus> = {
  DRAFT: "draft",
  PLANNED: "planned",
  ONGOING: "ongoing",
  PAST: "past",
  CANCELLED: "cancelled",
};

const BOOKING_STATUS: Record<PrismaBookingStatus, EvaluationBookingStatus> = {
  CONFIRMED: "confirmed",
  PENDING: "pending",
  CANCELLED: "cancelled",
};

const INVITE_STATUS: Record<PrismaInviteStatus, EvaluationInviteStatus> = {
  PENDING: "pending",
  ACCEPTED: "accepted",
  DECLINED: "declined",
};

/**
 * All ten persisted booking types, even though the HTTP API only creates six:
 * rows can exist that the API would not write (a seed, a later import), and
 * the engine must classify them rather than fail.
 */
const BOOKING_KIND: Record<PrismaBookingType, EvaluationBookingKind> = {
  FLIGHT: "flight",
  TRAIN: "train",
  BUS: "bus",
  FERRY: "ferry",
  CAR_RENTAL: "car-rental",
  TRANSFER: "transfer",
  ACCOMMODATION: "lodging",
  RESTAURANT: "restaurant",
  ACTIVITY: "activity",
  OTHER: "other",
};

function startEndpoint(booking: Booking): EvaluationEndpoint {
  return {
    at: instantFromStoredDate(booking.startAt, booking.startIanaZone),
    placeId: booking.startPlaceId,
  };
}

function endEndpoint(booking: Booking): EvaluationEndpoint | null {
  if (booking.endAt === null) return null;

  return {
    at: instantFromStoredDate(
      booking.endAt,
      booking.endIanaZone ?? booking.startIanaZone,
    ),
    placeId: booking.endPlaceId,
  };
}

const flightEndpointTimeSchema = z.object({
  local: localDateTimeSchema,
  ianaZone: z.string().trim().min(1),
});

/**
 * The only parts of a stored flight the engine reads: each segment's local
 * times and zones. It is deliberately not the strict stored-details schema:
 * rows written before the API existed (the hostile seed) keep the web's
 * embedded `traveler` objects, which that schema rejects, yet their times and
 * zones are perfectly good and must not make a flight unreadable. Unknown keys
 * are ignored.
 */
const flightSegmentTimesSchema = z.object({
  type: z.literal("flight"),
  segments: z
    .array(
      z.object({
        departure: flightEndpointTimeSchema,
        arrival: flightEndpointTimeSchema,
        // Only `travelerId` is read: the seed's embedded `traveler` objects
        // simply yield no id. Anything unreadable counts as "none recorded".
        travelers: z
          .array(z.object({ travelerId: z.string().nullish() }))
          .catch([]),
      }),
    )
    .min(1),
});

/**
 * The travelers recorded on one segment, as the optional `travelerIds` of a
 * leg: unique, sorted, assigned ids only. A segment that records none leaves
 * the field out, and the leg falls back to its booking's travelers.
 */
function legTravelers(
  travelers: readonly { travelerId?: string | null | undefined }[],
): { travelerIds?: readonly string[] } {
  const ids = [
    ...new Set(
      travelers.flatMap((traveler) =>
        typeof traveler.travelerId === "string" ? [traveler.travelerId] : [],
      ),
    ),
  ].sort();

  return ids.length === 0 ? {} : { travelerIds: ids };
}

/**
 * Reads a flight's legs from its stored segments, each endpoint in its own
 * airport zone. A round-trip itinerary stored as one booking therefore yields
 * its real crossings instead of one span from the first departure to the last
 * arrival.
 *
 * Only the first departure and the last arrival carry a place id, because the
 * booking stores only those two; intermediate endpoints have none.
 *
 * @returns The legs, or null when the stored details have no readable
 *   segments, in which case the engine treats the booking as having unknown
 *   legs.
 */
function flightLegs(booking: Booking): EvaluationLeg[] | null {
  const parsed = flightSegmentTimesSchema.safeParse(booking.details);
  if (!parsed.success) return null;

  const { segments } = parsed.data;

  try {
    return segments.map((segment, index) => ({
      ...legTravelers(segment.travelers),
      departure: {
        at: createInstant({
          local: segment.departure.local,
          ianaZone: segment.departure.ianaZone,
        }),
        placeId: index === 0 ? booking.startPlaceId : null,
      },
      arrival: {
        at: createInstant({
          local: segment.arrival.local,
          ianaZone: segment.arrival.ianaZone,
        }),
        placeId: index === segments.length - 1 ? booking.endPlaceId : null,
      },
    }));
  } catch {
    // A stored zone or local time that no longer resolves must not take the
    // whole trip's evaluation down; the booking simply becomes opaque.
    return null;
  }
}

function legsOf(
  booking: Booking,
  kind: EvaluationBookingKind,
  start: EvaluationEndpoint,
  end: EvaluationEndpoint | null,
): EvaluationLeg[] {
  switch (kind) {
    case "flight":
      return flightLegs(booking) ?? [];
    case "train":
    case "bus":
    case "ferry":
    case "transfer":
      return [{ departure: start, arrival: end }];
    default:
      return [];
  }
}

function travelerIdsByBooking(
  bookingTravelers: readonly BookingTraveler[],
): Map<string, string[]> {
  const byBooking = new Map<string, string[]>();

  for (const assignment of bookingTravelers) {
    const ids = byBooking.get(assignment.bookingId) ?? [];
    ids.push(assignment.travelerId);
    byBooking.set(assignment.bookingId, ids);
  }

  for (const ids of byBooking.values()) {
    ids.sort();
  }

  return byBooking;
}

/**
 * Builds the pure evaluation context of one trip from already-loaded rows.
 *
 * No I/O happens here: it only reshapes what the repositories returned, so
 * the number of database queries is fixed by the loader and independent of
 * how many bookings the trip has.
 *
 * @param snapshot The trip's rows.
 * @param now The injected current instant; the engine never reads the clock.
 */
export function toTripContext(
  snapshot: TripEvaluationSnapshot,
  now: Instant,
): TripContext {
  const travelersByBooking = travelerIdsByBooking(snapshot.bookingTravelers);

  const bookings: EvaluationBooking[] = snapshot.bookings.map((booking) => {
    const kind = BOOKING_KIND[booking.type];
    const start = startEndpoint(booking);
    const end = endEndpoint(booking);

    return {
      id: booking.id,
      kind,
      status: BOOKING_STATUS[booking.status],
      title: booking.title,
      start,
      end,
      legs: legsOf(booking, kind, start, end),
      travelerIds: travelersByBooking.get(booking.id) ?? [],
    };
  });

  return {
    now,
    trip: {
      id: snapshot.trip.id,
      destinationCity: snapshot.trip.destinationCity,
      placeId: snapshot.trip.placeId,
      ianaZone: snapshot.trip.ianaZone,
      startDate: storedDateToDateOnly(snapshot.trip.startDate),
      endDate: storedDateToDateOnly(snapshot.trip.endDate),
      status: TRIP_STATUS[snapshot.trip.status],
    },
    bookings,
    participants: snapshot.participants.map((participant) => ({
      travelerId: participant.travelerId,
      inviteStatus: INVITE_STATUS[participant.inviteStatus],
    })),
  };
}
