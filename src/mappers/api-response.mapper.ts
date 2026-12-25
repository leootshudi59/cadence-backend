import {
  storedDateToDateOnly,
  storedDateToTimeOnly,
  storedDateToUtcIso,
} from "../domain/time";
import {
  bookingDetailsStoredSchema,
  type BookingDetailsStored,
  type BookingResponse,
} from "../dtos/booking";
import type { BookingTravelerResponse } from "../dtos/booking-traveler";
import type {
  ConnectionPersonResponse,
  ConnectionStateResponse,
  GetConnectionsResponse,
} from "../dtos/connection";
import type { ParticipantResponse } from "../dtos/participant";
import type { PersonByHandleResponse } from "../dtos/people";
import type { ProfileResponse } from "../dtos/profile";
import type { TravelerResponse } from "../dtos/traveler";
import type { TripResponse } from "../dtos/trip";
import type { ViolationResponse } from "../dtos/violation";
import type { Violation } from "../domain/engine/types";
import type {
  ConnectionPerson,
  GroupedConnections,
} from "../domain/connections";
import type { ConnectionState } from "../services/connection.service";
import type { BookingRecord } from "../repositories/interfaces/IBookingRepository";
import type { PersonByHandle } from "../repositories/interfaces/IPersonRepository";
import type { TripRecord } from "../repositories/interfaces/ITripRepository";
import type { Profile, TripParticipant } from "../generated/prisma/client";
import {
  BookingStatus as PrismaBookingStatus,
  BookingType as PrismaBookingType,
  InviteStatus as PrismaInviteStatus,
  ParticipantRole as PrismaParticipantRole,
  TripStatus as PrismaTripStatus,
  VerificationStatus as PrismaVerificationStatus,
} from "../generated/prisma";

import type {
  BookingTravelerRecord,
  TravelerRecord,
} from "../repositories/types";

export function profileResponse(record: Profile): ProfileResponse {
  return {
    id: record.id,
    email: record.email,
    displayName: record.displayName,
    avatarUrl: record.avatarUrl,
    handle: record.handle,
    locale: record.locale,
    homeIanaZone: record.homeIanaZone,
    baseCurrency: record.baseCurrency,
    createdAt: storedDateToUtcIso(record.createdAt),
    updatedAt: storedDateToUtcIso(record.updatedAt),
  };
}

/**
 * An exact handle lookup's answer: these three fields and nothing else, picked
 * one by one so a column added to the lookup later can never reach a stranger.
 */
export function personByHandleResponse(
  person: PersonByHandle,
): PersonByHandleResponse {
  return {
    handle: person.handle,
    displayName: person.displayName,
    isSelf: person.isSelf,
  };
}

/**
 * Picks the three fields of the OTHER person, one by one, so a field added to a
 * row later can never reach a response.
 */
export function connectionPersonResponse(
  person: ConnectionPerson,
): ConnectionPersonResponse {
  return {
    connectionId: person.connectionId,
    handle: person.handle,
    displayName: person.displayName,
  };
}

export function connectionsResponse(
  grouped: GroupedConnections,
): GetConnectionsResponse {
  return {
    cadencers: grouped.cadencers.map(connectionPersonResponse),
    incoming: grouped.incoming.map(connectionPersonResponse),
    outgoing: grouped.outgoing.map(connectionPersonResponse),
  };
}

export function connectionStateResponse(
  state: ConnectionState,
): ConnectionStateResponse {
  return {
    connectionId: state.connectionId,
    handle: state.handle,
    displayName: state.displayName,
    status: state.status,
  };
}

export function travelerResponse(record: TravelerRecord): TravelerResponse {
  return {
    id: record.id,
    ownerId: record.ownerId,
    accountId: record.accountId,
    firstName: record.firstName,
    lastName: record.lastName,
    birthDate:
      record.birthDate === null ? null : storedDateToDateOnly(record.birthDate),
    nationality: record.nationality,
    residenceCountry: record.residenceCountry,
    earliestWakeTime:
      record.earliestWakeTime === null
        ? null
        : storedDateToTimeOnly(record.earliestWakeTime),
    latestEndTime:
      record.latestEndTime === null
        ? null
        : storedDateToTimeOnly(record.latestEndTime),
    maxActivitiesPerDay: record.maxActivitiesPerDay,
    breakMinutesPerDay: record.breakMinutesPerDay,
    napRequired: record.napRequired,
    napWindowStart:
      record.napWindowStart === null
        ? null
        : storedDateToTimeOnly(record.napWindowStart),
    napWindowEnd:
      record.napWindowEnd === null
        ? null
        : storedDateToTimeOnly(record.napWindowEnd),
    prefersLocalOverTouristic: record.prefersLocalOverTouristic,
    notes: record.notes,
    createdAt: storedDateToUtcIso(record.createdAt),
    updatedAt: storedDateToUtcIso(record.updatedAt),
  };
}

const TRIP_STATUS_RESPONSE: Record<PrismaTripStatus, TripResponse["status"]> = {
  DRAFT: "draft",
  PLANNED: "planned",
  ONGOING: "ongoing",
  PAST: "past",
  CANCELLED: "cancelled",
};
export function tripResponse(
  record: TripRecord,
  participantNames: ReadonlyMap<string, string> = new Map(),
): TripResponse {
  return {
    id: record.id,
    ownerId: record.ownerId,
    title: record.title,
    destinationCity: record.destinationCity,
    destinationCountry: record.destinationCountry,
    placeId: record.placeId,
    destinationIataCode:
      record.place?.category === "AIRPORT" ? record.place.iataCode : null,
    ianaZone: record.ianaZone,
    startDate: storedDateToDateOnly(record.startDate),
    endDate: storedDateToDateOnly(record.endDate),
    status: TRIP_STATUS_RESPONSE[record.status],
    budgetAmount: record.budgetAmount?.toString() ?? null,
    budgetCurrency: record.budgetCurrency,
    baseCurrency: record.baseCurrency,
    coverImageUrl: record.coverImageUrl,
    participants: record.participants.map((participant) => ({
      id: participant.id,
      travelerId: participant.travelerId,
      role: PARTICIPANT_ROLE_RESPONSE[participant.role],
      inviteStatus: INVITE_STATUS_RESPONSE[participant.inviteStatus],
      displayName: participantNames.get(participant.id) ?? null,
    })),
    createdAt: storedDateToUtcIso(record.createdAt),
    updatedAt: storedDateToUtcIso(record.updatedAt),
  };
}

const PARTICIPANT_ROLE_RESPONSE: Record<
  PrismaParticipantRole,
  ParticipantResponse["role"]
> = {
  OWNER: "owner",
  EDITOR: "editor",
  VIEWER: "viewer",
};

const INVITE_STATUS_RESPONSE: Record<
  PrismaInviteStatus,
  ParticipantResponse["inviteStatus"]
> = {
  PENDING: "pending",
  ACCEPTED: "accepted",
  DECLINED: "declined",
};

export function participantResponse(
  record: TripParticipant,
): ParticipantResponse {
  return {
    id: record.id,
    tripId: record.tripId,
    travelerId: record.travelerId,
    role: PARTICIPANT_ROLE_RESPONSE[record.role],
    inviteStatus: INVITE_STATUS_RESPONSE[record.inviteStatus],
    canViewDocuments: record.canViewDocuments,
    invitedAt: storedDateToUtcIso(record.invitedAt),
    respondedAt:
      record.respondedAt === null
        ? null
        : storedDateToUtcIso(record.respondedAt),
  };
}

const BOOKING_STATUS_RESPONSE: Record<
  PrismaBookingStatus,
  BookingResponse["status"]
> = {
  CONFIRMED: "confirmed",
  PENDING: "pending",
  CANCELLED: "cancelled",
};

const VERIFICATION_STATUS_RESPONSE: Record<
  PrismaVerificationStatus,
  BookingResponse["verificationStatus"]
> = {
  VERIFIED: "verified",
  NEEDS_REVIEW: "needs-review",
};
/** The coordinates of a stored place, or null when the booking has none there. */
function placeCoordinates(
  place: BookingRecord["startPlace"],
): BookingResponse["startCoordinates"] {
  return place === null
    ? null
    : { latitude: Number(place.lat), longitude: Number(place.lng) };
}

/** The details as the API shows them: the kept coordinates are shown elsewhere. */
function publicDetails(
  stored: BookingDetailsStored | undefined,
  type: BookingResponse["type"],
): BookingResponse["details"] {
  if (stored === undefined || stored.type !== type) return null;

  return stored.type === "flight" ? stored : { type: stored.type };
}

export function bookingResponse(record: BookingRecord): BookingResponse {
  const details = bookingDetailsStoredSchema.safeParse(record.details);
  const keptCoordinates =
    details.success && details.data.type !== "flight"
      ? details.data.coordinates
      : undefined;

  let type: BookingResponse["type"];

  switch (record.type) {
    case PrismaBookingType.FLIGHT:
      type = "flight";
      break;

    case PrismaBookingType.TRAIN:
      type = "train";
      break;

    case PrismaBookingType.ACCOMMODATION:
      type = "lodging";
      break;

    case PrismaBookingType.ACTIVITY:
      type = "activity";
      break;

    case PrismaBookingType.RESTAURANT:
      type = "restaurant";
      break;

    case PrismaBookingType.TRANSFER:
      type = "transport";
      break;

    default:
      throw new Error(`Unsupported API booking type "${record.type}"`);
  }
  return {
    id: record.id,
    tripId: record.tripId,
    type,
    title: record.title,
    providerName: record.providerName,
    confirmationNumber: record.confirmationNumber,
    status: BOOKING_STATUS_RESPONSE[record.status],
    startAt: storedDateToUtcIso(record.startAt),
    startIanaZone: record.startIanaZone,
    startPlaceId: record.startPlaceId,
    endAt: record.endAt === null ? null : storedDateToUtcIso(record.endAt),
    endIanaZone: record.endIanaZone,
    endPlaceId: record.endPlaceId,
    // A place's own coordinates, else the ones the caller gave for a point with
    // no place; never anything estimated.
    startCoordinates:
      placeCoordinates(record.startPlace) ?? keptCoordinates?.start ?? null,
    endCoordinates:
      placeCoordinates(record.endPlace) ?? keptCoordinates?.end ?? null,
    details: publicDetails(details.success ? details.data : undefined, type),
    verificationStatus: VERIFICATION_STATUS_RESPONSE[record.verificationStatus],
    extractionConfidence: record.extractionConfidence?.toNumber() ?? null,
    rawIngestionId: record.rawIngestionId,
    createdAt: storedDateToUtcIso(record.createdAt),
    updatedAt: storedDateToUtcIso(record.updatedAt),
  };
}

export function bookingTravelerResponse(
  record: BookingTravelerRecord,
): BookingTravelerResponse {
  return {
    id: record.id,
    bookingId: record.bookingId,
    travelerId: record.travelerId,
    seat: record.seat,
    ticketNumber: record.ticketNumber,
  };
}

/**
 * Maps a domain violation to its HTTP shape, copying each field explicitly so
 * nothing the engine adds later leaks into the response by accident.
 */
export function violationResponse(violation: Violation): ViolationResponse {
  return {
    ruleId: violation.ruleId,
    severity: violation.severity,
    message: violation.message,
    affectedTravelers: [...violation.affectedTravelers],
    relatedBookingIds: [...violation.relatedBookingIds],
    ...(violation.suggestion === undefined
      ? {}
      : { suggestion: violation.suggestion }),
    ...(violation.anchor === undefined
      ? {}
      : { anchor: { ...violation.anchor } }),
  };
}
