/**
 * A handle is how one person finds another by name: lowercase letters, digits
 * and underscore, 3 to 20 characters, unique across accounts.
 *
 * Everything that reads a handle from a caller (setting one, looking one up)
 * goes through `checkHandle`, so the normalization and the rules exist once.
 * The database repeats the FORMAT (a CHECK constraint, which also makes its
 * unique index case-insensitive); the reserved list lives here only.
 */

export const HANDLE_MIN_LENGTH = 3;
export const HANDLE_MAX_LENGTH = 20;

/** The stored form: already lowercase, so equality is the only comparison. */
export const HANDLE_PATTERN = /^[a-z0-9_]{3,20}$/;

/**
 * Words nobody may hold, so a handle can never pass for the service or for a
 * placeholder. Checked after the format, so "me" (below the 3-character
 * minimum) answers "invalid"; it stays listed in case the minimum changes.
 */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  "admin",
  "administrator",
  "anonymous",
  "api",
  "cadence",
  "cadencer",
  "cadencers",
  "help",
  "me",
  "null",
  "official",
  "root",
  "security",
  "staff",
  "support",
  "system",
  "team",
  "undefined",
  "www",
  "you",
]);

/**
 * What a caller typed, as a candidate handle: trimmed, ONE leading "@" removed,
 * then lowercased. Only the 26 ASCII capitals are lowercased: a look-alike
 * (the Kelvin sign, a fullwidth letter) must stay what it is and fail the
 * format, not silently turn into a different, valid handle.
 */
export function normalizeHandle(raw: string): string {
  const trimmed = raw.trim();
  const withoutAt = trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;

  return withoutAt.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export type HandleCheck =
  | { readonly kind: "valid"; readonly handle: string }
  | { readonly kind: "invalid" }
  | { readonly kind: "reserved" };

/** Normalizes, then judges: the format first, then the reserved list. */
export function checkHandle(raw: string): HandleCheck {
  const handle = normalizeHandle(raw);

  if (!HANDLE_PATTERN.test(handle)) return { kind: "invalid" };
  if (RESERVED_HANDLES.has(handle)) return { kind: "reserved" };

  return { kind: "valid", handle };
}
