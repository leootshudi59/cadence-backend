/**
 * EVERY stable error code the API can answer, in one place.
 *
 * A code is an UPPER_SNAKE_CASE string a client can branch on; it never changes
 * once published. `error` (the human text) stays in every body for
 * compatibility, but clients must not parse it. 401, 429, 503 and 5xx answers
 * carry no code on purpose: their status is the whole message, and the auth
 * routes keep their generic answers.
 *
 * `status` is the HTTP status the code is answered with and `meaning` is what
 * the OpenAPI document tells a client; a test asserts the format and that each
 * code is documented.
 */
export const ERROR_CODE_INFO = {
  // 400: the request itself is malformed or incomplete
  VALIDATION_FAILED: {
    status: 400,
    meaning: "A field of the request is missing, malformed or not allowed.",
  },
  MALFORMED_REQUEST: {
    status: 400,
    meaning: "The request body could not be read (for example invalid JSON).",
  },
  TRAVELERS_REQUIRED: {
    status: 400,
    meaning: "A booking needs at least one traveler.",
  },
  TRAVELERS_NOT_ALLOWED_FOR_FLIGHT: {
    status: 400,
    meaning:
      "A flight's travelers are listed in its segments, not in `travelers`.",
  },
  TRAVELER_DUPLICATED: {
    status: 400,
    meaning: "The same traveler is listed twice.",
  },
  HANDLE_INVALID: {
    status: 400,
    meaning:
      "A handle is 3 to 20 characters: lowercase letters, digits and underscores.",
  },
  HANDLE_RESERVED: {
    status: 400,
    meaning: "This handle is reserved and cannot be used.",
  },
  PASSWORD_REJECTED: {
    status: 400,
    meaning: "The password does not meet the requirements.",
  },
  EMAIL_REJECTED: {
    status: 400,
    meaning: "The email address is not accepted.",
  },
  // 403
  FORBIDDEN: {
    status: 403,
    meaning: "The signed-in account may not do this on this resource.",
  },
  // 404
  NOT_FOUND: {
    status: 404,
    meaning: "No such resource, or not visible to you.",
  },
  TRIP_NOT_FOUND: {
    status: 404,
    meaning: "No such trip, or not visible to you.",
  },
  BOOKING_NOT_FOUND: {
    status: 404,
    meaning: "No such booking, or not visible to you.",
  },
  BOOKING_TRAVELER_NOT_FOUND: {
    status: 404,
    meaning: "No such traveler assignment on this booking.",
  },
  PARTICIPANT_NOT_FOUND: {
    status: 404,
    meaning: "No such participant on this trip.",
  },
  TRAVELER_NOT_FOUND: {
    status: 404,
    meaning: "No such traveler, or not visible to you.",
  },
  PROFILE_NOT_FOUND: {
    status: 404,
    meaning: "The account has no profile yet.",
  },
  HANDLE_NOT_FOUND: {
    status: 404,
    meaning: "No account has exactly this handle.",
  },
  CONNECTION_NOT_FOUND: {
    status: 404,
    meaning:
      "No such connection request or connection, or it is not yours to answer or remove this way.",
  },
  // 409
  TRAVELER_REQUIRED: {
    status: 409,
    meaning: "The account has no traveler of its own: create it first.",
  },
  TRAVELER_ALREADY_PARTICIPANT: {
    status: 409,
    meaning: "The traveler is already on the trip with different settings.",
  },
  TRAVELER_ALREADY_ASSIGNED: {
    status: 409,
    meaning: "The traveler is already assigned to the booking differently.",
  },
  CONFIRMATION_NUMBER_TAKEN: {
    status: 409,
    meaning:
      "Another booking of the trip already has this confirmation number.",
  },
  ACCOUNT_ALREADY_LINKED: {
    status: 409,
    meaning: "The account is already linked to a traveler.",
  },
  HANDLE_TAKEN: {
    status: 409,
    meaning: "Another account already has this handle.",
  },
  HANDLE_REQUIRED: {
    status: 409,
    meaning: "Set your own handle before asking someone to connect.",
  },
  ALREADY_CONNECTED: {
    status: 409,
    meaning: "You and this person are already Cadencers.",
  },
  REQUEST_ALREADY_SENT: {
    status: 409,
    meaning:
      "You already asked this person to connect and they have not answered.",
  },
  // 422: well-formed, but the content cannot be accepted
  DATE_RANGE_INVALID: {
    status: 422,
    meaning: "The end date is before the start date.",
  },
  BUDGET_INCOMPLETE: {
    status: 422,
    meaning: "A budget needs both an amount and a currency, or neither.",
  },
  IATA_CODE_UNKNOWN: {
    status: 422,
    meaning: "No airport has this IATA code.",
  },
  COORDINATES_NO_ZONE: {
    status: 422,
    meaning:
      "No civil time zone exists at these coordinates (open water, for example).",
  },
  COORDINATES_AMBIGUOUS_ZONE: {
    status: 422,
    meaning: "Several time zones exist at these coordinates.",
  },
  DESTINATION_NO_NEARBY_PLACE: {
    status: 422,
    meaning:
      "No known place lies within 50 km of the coordinates to name the destination's city and country.",
  },
  LOCATION_UNUSABLE: {
    status: 422,
    meaning: "The stored place has no usable city, country or time zone.",
  },
  LOCAL_TIME_INVALID: {
    status: 422,
    meaning: "The local time does not exist in the location's time zone.",
  },
  SCHEDULE_REQUIRED: {
    status: 422,
    meaning: "A non-flight booking needs a schedule.",
  },
  SCHEDULE_END_BEFORE_START: {
    status: 422,
    meaning: "The booking ends before it starts.",
  },
  CONFIRMATION_NUMBER_MISMATCH: {
    status: 422,
    meaning:
      "The confirmation number and the flight's booking reference differ.",
  },
  FLIGHT_SEGMENT_REQUIRED: {
    status: 422,
    meaning: "A flight needs at least one segment.",
  },
  FLIGHT_ARRIVAL_BEFORE_DEPARTURE: {
    status: 422,
    meaning: "A flight segment arrives before it departs.",
  },
  FLIGHT_SEGMENTS_OUT_OF_ORDER: {
    status: 422,
    meaning: "Flight segments overlap or are out of order.",
  },
  FLIGHT_CHECK_IN_AFTER_DEPARTURE: {
    status: 422,
    meaning: "Check-in opens after the segment departs.",
  },
  FLIGHT_SCHEDULE_NOT_EDITABLE: {
    status: 422,
    meaning: "A flight's schedule can only change through its segments.",
  },
  BOOKING_TYPE_CHANGE_NEEDS_SCHEDULE: {
    status: 422,
    meaning: "Changing a flight into another type needs a new schedule.",
  },
  BOOKING_DETAILS_UNREADABLE: {
    status: 422,
    meaning:
      "The booking's stored details cannot be read, so they cannot be changed.",
  },
  TRAVELER_NOT_ON_TRIP: {
    status: 422,
    meaning: "The traveler is not a participant of the trip.",
  },
  EMAIL_CLAIM_INVALID: {
    status: 422,
    meaning: "The signed-in token carries no valid email.",
  },
  HOME_ZONE_INVALID: {
    status: 422,
    meaning: "The home time zone is not a valid IANA zone.",
  },
  CANNOT_CONNECT_SELF: {
    status: 422,
    meaning: "This handle is yours: a connection needs two different people.",
  },
} as const satisfies Record<
  string,
  { readonly meaning: string; readonly status: number }
>;

export type ErrorCode = keyof typeof ERROR_CODE_INFO;

export const ERROR_CODES = Object.keys(ERROR_CODE_INFO) as ErrorCode[];

/** What `code` means, one line per code, for the OpenAPI document. */
export function describeErrorCodes(): string {
  return ERROR_CODES.map(
    (code) =>
      `- \`${code}\` (${String(ERROR_CODE_INFO[code].status)}): ${ERROR_CODE_INFO[code].meaning}`,
  ).join("\n");
}

/** A JSON path from the body root, such as `details.segments[0].departure.iataCode`. */
export function fieldPath(path: readonly PropertyKey[]): string | undefined {
  const text = path.reduce<string>((joined, part) => {
    if (typeof part === "number") return `${joined}[${String(part)}]`;

    return joined === "" ? String(part) : `${joined}.${String(part)}`;
  }, "");

  return text === "" ? undefined : text;
}
