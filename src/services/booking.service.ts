import { Inject, Injectable } from "@nestjs/common";
import type { RequestAuth } from "../auth/types";
import {
  BOOKING_REPOSITORY,
  BOOKING_TRAVELER_REPOSITORY,
  PARTICIPANT_REPOSITORY,
  TRIP_REPOSITORY,
} from "../constants/repository-tokens.constants";
import {
  ConflictError,
  InvalidFlightScheduleError,
  InvalidInputError,
  InvalidRequestError,
  NotFoundError,
  UniqueConstraintViolationError,
} from "../domain/errors";
import {
  compareStoredDates,
  localDateTimeToStoredDate,
  type StoredDate,
} from "../domain/time";
import {
  bookingDetailsStoredSchema,
  type BookingDetailsInput,
  type BookingDetailsStored,
  type BookingStoredCoordinates,
  type CreateBookingBody,
  type UpdateBookingBody,
} from "../dtos/booking";
import type { LocalLocationTime } from "../dtos/location";
import type {
  BookingPersistenceInput,
  BookingRecord,
  BookingUpdatePersistenceInput,
  IBookingRepository,
} from "../repositories/interfaces/IBookingRepository";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import type { ITripRepository } from "../repositories/interfaces/ITripRepository";
import type {
  IBookingTravelerRepository,
  NormalizedBookingTraveler,
} from "../repositories/interfaces/IBookingTravelerRepository";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import { BookingType as PrismaBookingType } from "../generated/prisma";
import type { RlsTransactionClient } from "../repositories/types";
import { LocationService, type ResolvedLocation } from "./location.service";

interface PreparedBooking {
  details: BookingDetailsStored;
  endAt: StoredDate | null;
  endIanaZone: string | null;
  endPlaceId: string | null;
  startAt: StoredDate;
  startIanaZone: string;
  startPlaceId: string | null;
  travelers: NormalizedBookingTraveler[];
  type: BookingDetailsStored["type"];
}

interface PreparedSchedule {
  endAt: StoredDate | null;
  endIanaZone: string | null;
  endPlaceId: string | null;
  startAt: StoredDate;
  startIanaZone: string;
  startPlaceId: string | null;
}

/** A non-flight schedule, and the coordinates to keep for endpoints with no place. */
interface PlacedSchedule {
  coordinates: BookingStoredCoordinates | undefined;
  times: PreparedSchedule;
}

/**
 * A non-flight's details with the given coordinates (and none other): they are
 * kept only for an endpoint located by coordinates that no place exists for.
 */
function withCoordinates(
  details: BookingDetailsStored,
  coordinates: BookingStoredCoordinates | undefined,
): BookingDetailsStored {
  if (details.type === "flight") return details;

  const { coordinates: _previous, ...rest } = details;
  void _previous;

  return coordinates === undefined ? rest : { ...rest, coordinates };
}

/** The coordinates already kept on a stored non-flight's details, if any. */
function keptCoordinates(
  details: unknown,
): BookingStoredCoordinates | undefined {
  const parsed = bookingDetailsStoredSchema.safeParse(details);

  return parsed.success && parsed.data.type !== "flight"
    ? parsed.data.coordinates
    : undefined;
}

/**
 * Adds an optional property to an object only when its value is defined.
 *
 * This is mainly used when building stored booking details so optional API
 * fields remain absent instead of being persisted with an undefined value.
 */
function optionalField<T>(value: T | undefined, key: string): object {
  return value === undefined ? {} : { [key]: value };
}

/**
 * Builds the unique list of travelers associated with a flight booking.
 *
 * A traveler may appear in several flight segments. When the same traveler
 * has the same seat across all segments, that seat is preserved. When seat
 * assignments differ between segments, the booking-level seat is set to null.
 */
function normalizedTravelers(
  details: Extract<BookingDetailsStored, { type: "flight" }>,
): NormalizedBookingTraveler[] {
  const seatsByTraveler = new Map<string, Set<string | null>>();

  for (const segment of details.segments) {
    for (const traveler of segment.travelers) {
      if (traveler.travelerId === null) continue;
      const seats = seatsByTraveler.get(traveler.travelerId) ?? new Set();
      seats.add(traveler.seat ?? null);
      seatsByTraveler.set(traveler.travelerId, seats);
    }
  }

  return [...seatsByTraveler.entries()].map(([travelerId, seats]) => ({
    travelerId,
    seat: seats.size === 1 ? ([...seats][0] ?? null) : null,
  }));
}

/**
 * Extracts the persistence fields produced while preparing a booking.
 *
 * Common booking metadata such as title, status or confirmation number is
 * intentionally excluded because those values come directly from the API
 * request rather than from schedule/location normalization.
 */
function persistenceFields(
  prepared: PreparedBooking,
): Omit<
  BookingPersistenceInput,
  | "tripId"
  | "title"
  | "providerName"
  | "confirmationNumber"
  | "status"
  | "verificationStatus"
  | "extractionConfidence"
  | "rawIngestionId"
> {
  return {
    details: prepared.details,
    type: prepared.type,
    startAt: prepared.startAt,
    startIanaZone: prepared.startIanaZone,
    startPlaceId: prepared.startPlaceId,
    endAt: prepared.endAt,
    endIanaZone: prepared.endIanaZone,
    endPlaceId: prepared.endPlaceId,
  };
}

/** Where a traveler is first named in a flight's segments, as a body path. */
function flightTravelerField(
  details: BookingDetailsStored,
  travelerId: string,
): string {
  if (details.type === "flight") {
    for (const [s, segment] of details.segments.entries()) {
      const t = segment.travelers.findIndex(
        (traveler) => traveler.travelerId === travelerId,
      );
      if (t >= 0) {
        return `details.segments[${String(s)}].travelers[${String(t)}].travelerId`;
      }
    }
  }

  return "details.segments";
}

@Injectable()
export class BookingService {
  constructor(
    @Inject(BOOKING_REPOSITORY)
    private readonly bookingRepository: IBookingRepository,
    @Inject(BOOKING_TRAVELER_REPOSITORY)
    private readonly bookingTravelerRepository: IBookingTravelerRepository,
    @Inject(PARTICIPANT_REPOSITORY)
    private readonly participantRepository: IParticipantRepository,
    @Inject(TRIP_REPOSITORY)
    private readonly tripRepository: ITripRepository,
    private readonly locationService: LocationService,
    private readonly rlsUnitOfWork: RlsUnitOfWork,
  ) {}

  /**
   * Creates a booking AND its traveler assignments inside ONE authenticated RLS
   * transaction: either both exist or nothing does.
   *
   * Booking details and schedules are normalized before persistence. Flight
   * bookings derive their schedule and their travelers from their segments;
   * every other type takes its schedule and its `travelers` from the request.
   * A booking needs at least one traveler, and each must be on the trip.
   *
   * @param auth Verified authentication context.
   * @param tripId Trip receiving the booking.
   * @param input Validated booking creation payload.
   * @returns The created booking, with the coordinates of its places.
   * @throws NotFoundError When the trip does not exist or is not visible.
   * @throws InvalidRequestError When there are no travelers (`TRAVELERS_REQUIRED`),
   *   or travelers are sent for a flight, or one is listed twice.
   * @throws InvalidInputError When booking data is inconsistent or a traveler
   *   is not on the trip.
   * @throws ConflictError When a unique booking constraint is violated.
   */
  async create(
    auth: RequestAuth,
    tripId: string,
    input: CreateBookingBody,
  ): Promise<BookingRecord> {
    try {
      return await this.rlsUnitOfWork.execute(auth, async (transaction) => {
        await this.assertTripVisible(transaction, tripId);

        const prepared = await this.prepareNewBooking(
          transaction,
          input.details,
          input.schedule,
        );
        const travelers = await this.checkedTravelers(
          transaction,
          tripId,
          prepared.details,
          prepared.travelers,
          input.travelers,
        );
        const detailsReference =
          prepared.details.type === "flight"
            ? prepared.details.bookingReference
            : undefined;

        if (
          input.confirmationNumber !== undefined &&
          input.confirmationNumber !== null &&
          detailsReference !== undefined &&
          input.confirmationNumber !== detailsReference
        ) {
          throw new InvalidInputError(
            "confirmationNumber and details.bookingReference must match",
            "CONFIRMATION_NUMBER_MISMATCH",
            "confirmationNumber",
          );
        }

        const booking = await this.bookingRepository.create(transaction, {
          tripId,
          title: input.title,
          providerName: input.providerName ?? null,
          confirmationNumber:
            input.confirmationNumber ?? detailsReference ?? null,
          status: input.status,
          ...persistenceFields(prepared),
          verificationStatus: input.verificationStatus,
          extractionConfidence: input.extractionConfidence ?? null,
          rawIngestionId: input.rawIngestionId ?? null,
        });

        await this.bookingTravelerRepository.syncForBooking(
          transaction,
          booking.id,
          travelers,
        );
        return booking;
      });
    } catch (error) {
      if (error instanceof UniqueConstraintViolationError) {
        throw new ConflictError(
          "This confirmation number already exists on the trip",
          "CONFIRMATION_NUMBER_TAKEN",
          "confirmationNumber",
        );
      }
      throw error;
    }
  }

  /**
   * Returns all bookings belonging to a trip and visible through the
   * authenticated RLS transaction.
   *
   * @param auth Verified authentication context.
   * @param tripId Trip identifier.
   * @returns Prisma Booking objects belonging to the trip.
   */
  findAll(auth: RequestAuth, tripId: string): Promise<BookingRecord[]> {
    return this.rlsUnitOfWork.execute(auth, (transaction) =>
      this.bookingRepository.findAll(transaction, tripId),
    );
  }

  /**
   * Returns one booking belonging to a specific trip.
   *
   * @param auth Verified authentication context.
   * @param tripId Trip identifier.
   * @param bookingId Booking identifier.
   * @returns The matching Prisma Booking.
   * @throws NotFoundError When the booking does not exist or is not visible.
   */
  findById(
    auth: RequestAuth,
    tripId: string,
    bookingId: string,
  ): Promise<BookingRecord> {
    return this.rlsUnitOfWork.execute(auth, (transaction) =>
      this.findByIdInTransaction(transaction, tripId, bookingId),
    );
  }

  /**
   * Updates a booking inside the authenticated RLS transaction.
   *
   * Partial API input is converted into a BookingUpdatePersistenceInput.
   * Flight details trigger full flight schedule preparation, while non-flight
   * schedules are resolved through LocationService.
   *
   * Who the booking is for changes ONLY when the request sends it: a flight's
   * `details` carry its travelers in the segments, any other type sends
   * `travelers`. Changing a non-flight's details, schedule or status never
   * touches its assignments. Whatever is sent is validated exactly as on
   * creation, in the same transaction.
   *
   * Confirmation numbers are kept consistent with flight booking references.
   *
   * @param auth Verified authentication context.
   * @param tripId Trip identifier.
   * @param bookingId Booking identifier.
   * @param input Validated partial booking update payload.
   * @returns The updated booking, with the coordinates of its places.
   * @throws NotFoundError When the booking does not exist or is not visible.
   * @throws InvalidInputError When booking data is inconsistent.
   * @throws InvalidRequestError When the travelers sent are empty, duplicated
   *   or sent for a flight.
   * @throws ConflictError When a unique booking constraint is violated.
   */
  async update(
    auth: RequestAuth,
    tripId: string,
    bookingId: string,
    input: UpdateBookingBody,
  ): Promise<BookingRecord> {
    try {
      return await this.rlsUnitOfWork.execute(auth, async (transaction) => {
        const existing = await this.findByIdInTransaction(
          transaction,
          tripId,
          bookingId,
        );
        const record: BookingUpdatePersistenceInput = {};
        /** Set only when the request sends who the booking is for. */
        let travelers: NormalizedBookingTraveler[] | undefined;

        if (input.title !== undefined) record.title = input.title;
        if (input.providerName !== undefined) {
          record.providerName = input.providerName;
        }
        if (input.confirmationNumber !== undefined) {
          record.confirmationNumber = input.confirmationNumber;
        }
        if (input.status !== undefined) record.status = input.status;
        if (input.verificationStatus !== undefined) {
          record.verificationStatus = input.verificationStatus;
        }
        if (input.extractionConfidence !== undefined) {
          record.extractionConfidence = input.extractionConfidence;
        }
        if (input.rawIngestionId !== undefined) {
          record.rawIngestionId = input.rawIngestionId;
        }

        if (input.details?.type === "flight") {
          if (input.schedule !== undefined) {
            throw new InvalidInputError(
              "Flight schedules are derived from their segments",
              "FLIGHT_SCHEDULE_NOT_EDITABLE",
              "schedule",
            );
          }
          const prepared = await this.prepareFlight(transaction, input.details);
          Object.assign(record, persistenceFields(prepared));
          travelers = await this.checkedTravelers(
            transaction,
            tripId,
            prepared.details,
            prepared.travelers,
            input.travelers,
          );
        } else if (input.schedule !== undefined) {
          if (
            existing.type === PrismaBookingType.FLIGHT &&
            input.details === undefined
          ) {
            throw new InvalidInputError(
              "A flight schedule can only be changed through flight segments",
              "FLIGHT_SCHEDULE_NOT_EDITABLE",
              "schedule",
            );
          }
          const placed = await this.prepareSchedule(
            transaction,
            input.schedule,
          );
          Object.assign(record, placed.times);
          // The details are rewritten too: the coordinates they keep follow
          // the new locations, and nothing else about them changes.
          const details = withCoordinates(
            bookingDetailsStoredSchema.parse(
              input.details ?? this.readableDetails(existing.details),
            ),
            placed.coordinates,
          );
          record.details = details;
          record.type = details.type;
        } else if (input.details !== undefined) {
          if (existing.type === PrismaBookingType.FLIGHT) {
            throw new InvalidInputError(
              "Changing a flight to a non-flight booking requires a new schedule",
              "BOOKING_TYPE_CHANGE_NEEDS_SCHEDULE",
              "schedule",
            );
          }
          // New details keep the coordinates the booking already had.
          const details = withCoordinates(
            bookingDetailsStoredSchema.parse(input.details),
            keptCoordinates(existing.details),
          );
          record.details = details;
          record.type = details.type;
        }

        if (input.travelers !== undefined && travelers === undefined) {
          const finalDetails = bookingDetailsStoredSchema.safeParse(
            record.details ?? existing.details,
          );
          if (!finalDetails.success) {
            throw new InvalidInputError(
              "The booking's stored details cannot be read",
              "BOOKING_DETAILS_UNREADABLE",
              "details",
            );
          }
          travelers = await this.checkedTravelers(
            transaction,
            tripId,
            finalDetails.data,
            [],
            input.travelers,
          );
        }

        const finalDetails = bookingDetailsStoredSchema.safeParse(
          record.details ?? existing.details,
        );
        const finalReference =
          finalDetails.success && finalDetails.data.type === "flight"
            ? finalDetails.data.bookingReference
            : undefined;
        const finalConfirmation =
          record.confirmationNumber === undefined
            ? existing.confirmationNumber
            : record.confirmationNumber;
        if (
          finalConfirmation !== null &&
          finalReference !== undefined &&
          finalConfirmation !== finalReference
        ) {
          throw new InvalidInputError(
            "confirmationNumber and details.bookingReference must match",
            "CONFIRMATION_NUMBER_MISMATCH",
            "confirmationNumber",
          );
        }

        // Sending only `travelers` changes no column of the booking: there is
        // nothing to write to its row (an UPDATE with no columns matches no row).
        const booking =
          Object.keys(record).length === 0
            ? existing
            : await this.bookingRepository.update(
                transaction,
                tripId,
                bookingId,
                record,
              );
        if (booking === null) throw new NotFoundError("Booking");

        if (travelers !== undefined) {
          await this.bookingTravelerRepository.syncForBooking(
            transaction,
            bookingId,
            travelers,
          );
        }
        return booking;
      });
    } catch (error) {
      if (error instanceof UniqueConstraintViolationError) {
        throw new ConflictError(
          "This confirmation number already exists on the trip",
          "CONFIRMATION_NUMBER_TAKEN",
          "confirmationNumber",
        );
      }
      throw error;
    }
  }

  /**
   * Deletes a booking from a trip through the authenticated RLS transaction.
   *
   * @param auth Verified authentication context.
   * @param tripId Trip identifier.
   * @param bookingId Booking identifier.
   * @throws NotFoundError When no matching booking could be deleted.
   */
  delete(auth: RequestAuth, tripId: string, bookingId: string): Promise<void> {
    return this.rlsUnitOfWork.execute(auth, async (transaction) => {
      if (
        !(await this.bookingRepository.delete(transaction, tripId, bookingId))
      ) {
        throw new NotFoundError("Booking");
      }
    });
  }

  /**
   * Converts a local date-time into the stored UTC instant associated with
   * the resolved location's IANA timezone.
   *
   * @param local Local date-time received from the booking payload.
   * @param location Resolved geographic location containing the IANA timezone.
   * @param field Where the local time sits in the request body.
   * @returns Database-compatible UTC date.
   * @throws InvalidInputError When the local time cannot be resolved.
   */
  private resolvedInstant(
    local: string,
    location: ResolvedLocation,
    field: string,
  ): StoredDate {
    try {
      return localDateTimeToStoredDate({ local, ianaZone: location.ianaZone });
    } catch {
      throw new InvalidInputError(
        `Invalid local time "${local}" in "${location.ianaZone}"`,
        "LOCAL_TIME_INVALID",
        field,
      );
    }
  }

  /**
   * Normalizes and validates a flight booking before persistence.
   *
   * Airport locations are resolved from their IATA codes, local departure and
   * arrival times are converted into UTC instants, and segment chronology is
   * validated.
   *
   * The method also builds the stored flight details and derives the booking
   * start/end schedule and normalized traveler assignments.
   *
   * @param transaction Current authenticated RLS transaction.
   * @param details Validated flight details received from the API.
   * @returns Fully prepared flight booking persistence data.
   * @throws InvalidFlightScheduleError When segments contain an invalid schedule.
   */
  private async prepareFlight(
    transaction: RlsTransactionClient,
    details: Extract<BookingDetailsInput, { type: "flight" }>,
  ): Promise<PreparedBooking> {
    let previousArrival: StoredDate | null = null;
    let firstStart: PreparedSchedule | null = null;
    let lastArrivalLocation: ResolvedLocation | null = null;
    const storedSegments: Extract<
      BookingDetailsStored,
      { type: "flight" }
    >["segments"] = [];

    for (const [index, segment] of details.segments.entries()) {
      const at = `details.segments[${String(index)}]`;
      const departureLocation = await this.locationService.resolve(
        transaction,
        { source: "iata", iataCode: segment.departure.iataCode },
        `${at}.departure`,
      );
      const arrivalLocation = await this.locationService.resolve(
        transaction,
        { source: "iata", iataCode: segment.arrival.iataCode },
        `${at}.arrival`,
      );
      const departureAt = this.resolvedInstant(
        segment.departure.local,
        departureLocation,
        `${at}.departure.local`,
      );
      const arrivalAt = this.resolvedInstant(
        segment.arrival.local,
        arrivalLocation,
        `${at}.arrival.local`,
      );

      if (compareStoredDates(arrivalAt, departureAt) <= 0) {
        throw new InvalidFlightScheduleError(
          `Flight ${segment.carrierCode}${segment.flightNumber} must arrive after it departs`,
          "FLIGHT_ARRIVAL_BEFORE_DEPARTURE",
          `${at}.arrival.local`,
        );
      }
      if (
        previousArrival !== null &&
        compareStoredDates(departureAt, previousArrival) < 0
      ) {
        throw new InvalidFlightScheduleError(
          "Flight segments overlap or are out of order",
          "FLIGHT_SEGMENTS_OUT_OF_ORDER",
          `${at}.departure.local`,
        );
      }
      if (segment.checkInOpensLocal !== undefined) {
        const checkInAt = this.resolvedInstant(
          segment.checkInOpensLocal,
          departureLocation,
          `${at}.checkInOpensLocal`,
        );
        if (compareStoredDates(checkInAt, departureAt) > 0) {
          throw new InvalidFlightScheduleError(
            "checkInOpensLocal must not be after the segment departure",
            "FLIGHT_CHECK_IN_AFTER_DEPARTURE",
            `${at}.checkInOpensLocal`,
          );
        }
      }

      if (firstStart === null) {
        firstStart = {
          startAt: departureAt,
          startIanaZone: departureLocation.ianaZone,
          startPlaceId: departureLocation.placeId,
          endAt: arrivalAt,
          endIanaZone: arrivalLocation.ianaZone,
          endPlaceId: arrivalLocation.placeId,
        };
      }
      previousArrival = arrivalAt;
      lastArrivalLocation = arrivalLocation;

      storedSegments.push({
        airlineName: segment.airlineName,
        carrierCode: segment.carrierCode,
        flightNumber: segment.flightNumber,
        ...optionalField(segment.operatingCarrierName, "operatingCarrierName"),
        ...optionalField(segment.operatingCarrierCode, "operatingCarrierCode"),
        ...optionalField(segment.aircraftType, "aircraftType"),
        ...optionalField(segment.cabinClass, "cabinClass"),
        ...optionalField(segment.fareType, "fareType"),
        departure: {
          iataCode: segment.departure.iataCode,
          airportName: departureLocation.name,
          city: departureLocation.city,
          local: segment.departure.local,
          ianaZone: departureLocation.ianaZone,
          ...optionalField(segment.departure.terminal, "terminal"),
          ...optionalField(segment.departure.gate, "gate"),
        },
        arrival: {
          iataCode: segment.arrival.iataCode,
          airportName: arrivalLocation.name,
          city: arrivalLocation.city,
          local: segment.arrival.local,
          ianaZone: arrivalLocation.ianaZone,
          ...optionalField(segment.arrival.terminal, "terminal"),
          ...optionalField(segment.arrival.gate, "gate"),
        },
        ...optionalField(segment.checkInOpensLocal, "checkInOpensLocal"),
        travelers: segment.travelers.map((traveler) => ({
          travelerId: traveler.travelerId,
          ...optionalField(traveler.seat, "seat"),
          ...optionalField(traveler.baggage, "baggage"),
          ...optionalField(traveler.checkInStatus, "checkInStatus"),
        })),
      });
    }

    if (
      firstStart === null ||
      previousArrival === null ||
      lastArrivalLocation === null
    ) {
      throw new InvalidFlightScheduleError(
        "At least one flight segment is required",
        "FLIGHT_SEGMENT_REQUIRED",
        "details.segments",
      );
    }

    const detailsStored = bookingDetailsStoredSchema.parse({
      type: "flight",
      ...optionalField(details.bookingReference, "bookingReference"),
      segments: storedSegments,
    });
    if (detailsStored.type !== "flight") {
      throw new InvalidFlightScheduleError(
        "Expected validated flight details",
        "FLIGHT_SEGMENT_REQUIRED",
        "details",
      );
    }

    return {
      details: detailsStored,
      type: "flight",
      startAt: firstStart.startAt,
      startIanaZone: firstStart.startIanaZone,
      startPlaceId: firstStart.startPlaceId,
      endAt: previousArrival,
      endIanaZone: lastArrivalLocation.ianaZone,
      endPlaceId: lastArrivalLocation.placeId,
      travelers: normalizedTravelers(detailsStored),
    };
  }

  /**
   * Resolves and validates the schedule of a non-flight booking.
   *
   * Start and optional end locations are resolved through LocationService,
   * then their local date-times are converted into stored UTC instants.
   *
   * @param transaction Current authenticated RLS transaction.
   * @param schedule Booking start and optional end schedule.
   * @returns The persistence schedule (Place ids and zones) and the coordinates
   * to keep for endpoints located by coordinates no place exists for.
   * @throws InvalidInputError When the end occurs before the start.
   */
  private async prepareSchedule(
    transaction: RlsTransactionClient,
    schedule: {
      start: LocalLocationTime;
      end?: LocalLocationTime | null | undefined;
    },
  ): Promise<PlacedSchedule> {
    const startLocation = await this.locationService.resolve(
      transaction,
      schedule.start.location,
      "schedule.start.location",
    );
    const startAt = this.resolvedInstant(
      schedule.start.local,
      startLocation,
      "schedule.start.local",
    );

    const keptStart =
      startLocation.placeId === null ? startLocation.coordinates : undefined;

    if (schedule.end === undefined || schedule.end === null) {
      return {
        coordinates: keptStart === undefined ? undefined : { start: keptStart },
        times: {
          startAt,
          startIanaZone: startLocation.ianaZone,
          startPlaceId: startLocation.placeId,
          endAt: null,
          endIanaZone: null,
          endPlaceId: null,
        },
      };
    }

    const endLocation = await this.locationService.resolve(
      transaction,
      schedule.end.location,
      "schedule.end.location",
    );
    const endAt = this.resolvedInstant(
      schedule.end.local,
      endLocation,
      "schedule.end.local",
    );
    if (compareStoredDates(endAt, startAt) < 0) {
      throw new InvalidInputError(
        "Booking end must not be before its start",
        "SCHEDULE_END_BEFORE_START",
        "schedule.end.local",
      );
    }

    const keptEnd =
      endLocation.placeId === null ? endLocation.coordinates : undefined;
    const kept = {
      ...(keptStart === undefined ? {} : { start: keptStart }),
      ...(keptEnd === undefined ? {} : { end: keptEnd }),
    };

    return {
      coordinates: Object.keys(kept).length === 0 ? undefined : kept,
      times: {
        startAt,
        startIanaZone: startLocation.ianaZone,
        startPlaceId: startLocation.placeId,
        endAt,
        endIanaZone: endLocation.ianaZone,
        endPlaceId: endLocation.placeId,
      },
    };
  }

  /**
   * Prepares booking-specific details and schedule information for creation.
   *
   * Flight bookings derive their schedule directly from flight segments.
   * Other booking types require an explicit schedule supplied by the API.
   *
   * @param transaction Current authenticated RLS transaction.
   * @param details Booking details discriminated by booking type.
   * @param schedule Optional booking schedule supplied by the API.
   * @returns Prepared booking data ready for persistence.
   * @throws InvalidInputError When a non-flight booking has no schedule.
   */
  private async prepareNewBooking(
    transaction: RlsTransactionClient,
    details: BookingDetailsInput,
    schedule: CreateBookingBody["schedule"],
  ): Promise<PreparedBooking> {
    if (details.type === "flight") {
      return this.prepareFlight(transaction, details);
    }
    if (schedule === undefined) {
      throw new InvalidInputError(
        "A resolved schedule is required for non-flight bookings",
        "SCHEDULE_REQUIRED",
        "schedule",
      );
    }
    const placed = await this.prepareSchedule(transaction, schedule);
    const storedDetails = withCoordinates(
      bookingDetailsStoredSchema.parse(details),
      placed.coordinates,
    );
    return {
      ...placed.times,
      details: storedDetails,
      type: storedDetails.type,
      travelers: [],
    };
  }

  /**
   * Finds a booking inside an already-open RLS transaction.
   *
   * This helper is used by other service methods to avoid opening a nested
   * RLS transaction when the booking must first be loaded and validated.
   *
   * @param transaction Current authenticated RLS transaction.
   * @param tripId Trip identifier.
   * @param bookingId Booking identifier.
   * @returns The matching Prisma Booking.
   * @throws NotFoundError When the booking does not exist or is not visible.
   */
  private async findByIdInTransaction(
    transaction: RlsTransactionClient,
    tripId: string,
    bookingId: string,
  ): Promise<BookingRecord> {
    const booking = await this.bookingRepository.findById(
      transaction,
      tripId,
      bookingId,
    );
    if (booking === null) throw new NotFoundError("Booking");
    return booking;
  }

  /**
   * Refuses a booking aimed at a trip that does not exist or that the caller
   * cannot see, as a 404, instead of letting the database fail on a foreign key.
   */
  private async assertTripVisible(
    transaction: RlsTransactionClient,
    tripId: string,
  ): Promise<void> {
    if ((await this.tripRepository.findRowById(transaction, tripId)) === null) {
      throw new NotFoundError("Trip");
    }
  }

  /**
   * Decides and validates who a booking is for.
   *
   * - A flight's travelers come from its segments; sending `travelers` as well
   *   is refused, so there is never a second, conflicting list.
   * - Any other type takes `travelers` from the request.
   * - There must be at least one, none twice, each a participant of the trip.
   *
   * @param details The booking's final details (decides which rule applies).
   * @param fromSegments The travelers already derived from a flight's segments.
   * @param requested The `travelers` the request sent, when it sent any.
   * @throws InvalidRequestError When there are none, one is repeated, or
   *   `travelers` is sent for a flight.
   * @throws InvalidInputError When a traveler is not on the trip.
   */
  private async checkedTravelers(
    transaction: RlsTransactionClient,
    tripId: string,
    details: BookingDetailsStored,
    fromSegments: NormalizedBookingTraveler[],
    requested: CreateBookingBody["travelers"],
  ): Promise<NormalizedBookingTraveler[]> {
    const isFlight = details.type === "flight";

    if (isFlight && requested !== undefined) {
      throw new InvalidRequestError(
        "A flight's travelers are listed in its segments, not in travelers",
        "TRAVELERS_NOT_ALLOWED_FOR_FLIGHT",
        "travelers",
      );
    }

    const travelers: NormalizedBookingTraveler[] = isFlight
      ? fromSegments
      : (requested ?? []).map((traveler) => ({
          travelerId: traveler.travelerId,
          seat: traveler.seat ?? null,
          ticketNumber: traveler.ticketNumber ?? null,
        }));

    if (travelers.length === 0) {
      throw new InvalidRequestError(
        "A booking needs at least one traveler",
        "TRAVELERS_REQUIRED",
        isFlight ? "details.segments" : "travelers",
      );
    }

    const seen = new Set<string>();
    for (const [index, traveler] of travelers.entries()) {
      if (seen.has(traveler.travelerId)) {
        throw new InvalidRequestError(
          "The same traveler is listed twice",
          "TRAVELER_DUPLICATED",
          `travelers[${String(index)}].travelerId`,
        );
      }
      seen.add(traveler.travelerId);
    }

    const onTrip = new Set(
      (await this.participantRepository.findAll(transaction, tripId)).map(
        (participant) => participant.travelerId,
      ),
    );

    for (const [index, traveler] of travelers.entries()) {
      if (!onTrip.has(traveler.travelerId)) {
        throw new InvalidInputError(
          "A traveler is not a participant of this trip",
          "TRAVELER_NOT_ON_TRIP",
          isFlight
            ? flightTravelerField(details, traveler.travelerId)
            : `travelers[${String(index)}].travelerId`,
        );
      }
    }

    return travelers;
  }

  /** A booking's stored details, or a clear error when they cannot be read. */
  private readableDetails(stored: unknown): BookingDetailsStored {
    const parsed = bookingDetailsStoredSchema.safeParse(stored);

    if (!parsed.success) {
      throw new InvalidInputError(
        "The booking's stored details cannot be read",
        "BOOKING_DETAILS_UNREADABLE",
        "details",
      );
    }

    return parsed.data;
  }
}
