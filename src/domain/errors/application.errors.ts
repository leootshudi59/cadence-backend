export class NotFoundError extends Error {
  constructor(readonly resource: string) {
    super(`${resource} not found`);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends Error {
  /** A stable, machine-readable reason, when the error has one. */
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "ConflictError";
    this.code = code;
  }
}

/**
 * The signed-in account has no traveler of its own, so it cannot be a trip's
 * owner participant. Nothing has been written when this is thrown.
 */
export class TravelerRequiredError extends ConflictError {
  constructor() {
    super(
      "Your account has no traveler profile yet: create it before creating a trip",
      "traveler_required",
    );
    this.name = "TravelerRequiredError";
  }
}

export class InvalidInputError extends Error {
  /** A stable, machine-readable reason, when the error has one. */
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "InvalidInputError";
    this.code = code;
  }
}

/** Stable codes of an unplaceable destination or location (HTTP 422). */
export type UnresolvedLocationCode =
  | "coordinates_ambiguous_zone"
  | "coordinates_no_zone"
  | "destination_no_nearby_place"
  | "iata_code_unknown";

export class UnresolvedTimezoneError extends InvalidInputError {
  constructor(message: string, code?: UnresolvedLocationCode) {
    super(message, code);
    this.name = "UnresolvedTimezoneError";
  }
}

export class InvalidTripDateRangeError extends InvalidInputError {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTripDateRangeError";
  }
}

export class InvalidFlightScheduleError extends InvalidInputError {
  constructor(message: string) {
    super(message);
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
