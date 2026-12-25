import type { ErrorCode } from "./error-codes";

/** What a client can branch on: a stable code and, when one input is at fault, its path. */
interface CodedError {
  readonly code: ErrorCode;
  readonly field: string | undefined;
}

const NOT_FOUND_CODES: Readonly<Record<string, ErrorCode>> = {
  Booking: "BOOKING_NOT_FOUND",
  "Booking traveler": "BOOKING_TRAVELER_NOT_FOUND",
  Connection: "CONNECTION_NOT_FOUND",
  Handle: "HANDLE_NOT_FOUND",
  Profile: "PROFILE_NOT_FOUND",
  Traveler: "TRAVELER_NOT_FOUND",
  Trip: "TRIP_NOT_FOUND",
  "Trip participant": "PARTICIPANT_NOT_FOUND",
};

export class NotFoundError extends Error implements CodedError {
  readonly code: ErrorCode;
  readonly field = undefined;

  constructor(readonly resource: string) {
    super(`${resource} not found`);
    this.name = "NotFoundError";
    this.code = NOT_FOUND_CODES[resource] ?? "NOT_FOUND";
  }
}

/** HTTP 409: the request is fine but clashes with what already exists. */
export class ConflictError extends Error implements CodedError {
  field: string | undefined;

  constructor(
    message: string,
    readonly code: ErrorCode,
    field?: string,
  ) {
    super(message);
    this.name = "ConflictError";
    this.field = field;
  }
}

/**
 * The signed-in account has no traveler of its own, so it cannot be a trip's
 * owner participant or hold a handle (nobody could invite it). Nothing has been
 * written when this is thrown.
 */
export class TravelerRequiredError extends ConflictError {
  constructor(
    message = "Your account has no traveler profile yet: create it before creating a trip",
  ) {
    super(message, "TRAVELER_REQUIRED");
    this.name = "TravelerRequiredError";
  }
}

/** HTTP 400: the request is malformed or incomplete in a way only the caller can fix. */
export class InvalidRequestError extends Error implements CodedError {
  field: string | undefined;

  constructor(
    message: string,
    readonly code: ErrorCode,
    field?: string,
  ) {
    super(message);
    this.name = "InvalidRequestError";
    this.field = field;
  }
}

/** HTTP 403: authenticated, but not allowed to do this. */
export class ForbiddenActionError extends Error implements CodedError {
  readonly code: ErrorCode = "FORBIDDEN";
  readonly field = undefined;

  constructor(message = "You are not allowed to do this") {
    super(message);
    this.name = "ForbiddenActionError";
  }
}

/** HTTP 422: well-formed, but the content cannot be accepted. */
export class InvalidInputError extends Error implements CodedError {
  field: string | undefined;

  constructor(
    message: string,
    readonly code: ErrorCode,
    field?: string,
  ) {
    super(message);
    this.name = "InvalidInputError";
    this.field = field;
  }

  /** Names the input at fault, unless the thrower already did. */
  at(field: string): this {
    this.field ??= field;

    return this;
  }
}

export class UnresolvedTimezoneError extends InvalidInputError {
  constructor(message: string, code: ErrorCode, field?: string) {
    super(message, code, field);
    this.name = "UnresolvedTimezoneError";
  }
}

export class InvalidTripDateRangeError extends InvalidInputError {
  constructor(message: string) {
    super(message, "DATE_RANGE_INVALID", "endDate");
    this.name = "InvalidTripDateRangeError";
  }
}

export class InvalidFlightScheduleError extends InvalidInputError {
  constructor(message: string, code: ErrorCode, field?: string) {
    super(message, code, field);
    this.name = "InvalidFlightScheduleError";
  }
}

/** Infrastructure-neutral signal translated into a use-case-specific conflict. */
export class UniqueConstraintViolationError extends Error {
  constructor() {
    super("A unique persistence constraint was violated");
    this.name = "UniqueConstraintViolationError";
  }
}

/**
 * Login or refresh was refused. It deliberately says nothing about WHY — wrong
 * password, unknown account, unconfirmed account and dead refresh token all
 * look the same — so the response cannot be used to find out which accounts
 * exist.
 */
export class AuthenticationFailedError extends Error {
  constructor() {
    super("Authentication failed");
    this.name = "AuthenticationFailedError";
  }
}

/** The identity provider could not be reached or answered unusably. */
export class AuthServiceUnavailableError extends Error {
  constructor() {
    super("Authentication service unavailable");
    this.name = "AuthServiceUnavailableError";
  }
}

/** The identity provider is rate-limiting this API. */
export class AuthRateLimitedError extends Error {
  constructor() {
    super("Authentication rate limited");
    this.name = "AuthRateLimitedError";
  }
}

/**
 * The identity provider refused a sign-up for a reason that depends only on
 * what the caller sent, never on whether the address already has an account.
 * The reason is a fixed vocabulary: the provider's own message is never passed
 * on, since it can echo the address or the password.
 */
export class SignupRejectedError extends Error {
  constructor(readonly reason: "invalid_email" | "weak_password") {
    super(`Sign-up rejected: ${reason}`);
    this.name = "SignupRejectedError";
  }
}
