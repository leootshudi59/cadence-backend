/** Injection token for the offline coordinate → IANA zone resolver. */
export const TIMEZONE_RESOLVER = Symbol("TIMEZONE_RESOLVER");

/**
 * How far from a destination's coordinates the nearest known place may be to
 * lend its city and country to the trip. Beyond it nothing is borrowed: a name
 * taken from a place far away would be a guess.
 */
export const NEAREST_PLACE_RADIUS_KM = 50;
