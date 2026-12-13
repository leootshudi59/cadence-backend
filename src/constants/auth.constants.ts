export const SUPABASE_JWT_AUDIENCE = "authenticated";

export const SUPABASE_JWT_ALGORITHMS = ["ES256", "RS256"] as const;

export const SUPABASE_JWKS_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
export const SUPABASE_JWKS_COOLDOWN_MS = 30 * 1000;
export const SUPABASE_JWKS_TIMEOUT_MS = 5 * 1000;

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const BEARER_AUTH_SCHEME = "bearerAuth";
export const IS_PUBLIC_ROUTE = "cadence:is-public";

/**
 * The only routes that may be public. A handler needs BOTH the `@Public()`
 * marker and an exact method + path match here, so marking a route public by
 * mistake never opens it.
 */
export const PUBLIC_ROUTES: readonly {
  readonly method: string;
  readonly path: string;
}[] = [
  { method: "GET", path: "/health" },
  { method: "POST", path: "/auth/login" },
  { method: "POST", path: "/auth/refresh" },
  { method: "POST", path: "/auth/signup" },
  { method: "POST", path: "/auth/signup/resend" },
  { method: "POST", path: "/auth/verify" },
];

/** How long one call to Supabase Auth may take before it counts as unreachable. */
export const SUPABASE_AUTH_TIMEOUT_MS = 8 * 1000;

/** How long one call to the email provider may take before it counts as unreachable. */
export const EMAIL_PROVIDER_TIMEOUT_MS = 8 * 1000;

/** Auth route limits per client IP, per window. */
export const AUTH_THROTTLE_WINDOW_MS = 60 * 1000;
export const AUTH_LOGIN_LIMIT_PER_WINDOW = 5;
export const AUTH_REFRESH_LIMIT_PER_WINDOW = 30;
export const AUTH_LOGOUT_LIMIT_PER_WINDOW = 30;

/** Sign-up route limits per client IP, per window. */
export const SIGNUP_THROTTLE_WINDOW_MS = 60 * 60 * 1000;
export const SIGNUP_LIMIT_PER_WINDOW = 5;
export const SIGNUP_RESEND_LIMIT_PER_WINDOW = 3;
export const VERIFY_THROTTLE_WINDOW_MS = 15 * 60 * 1000;
export const VERIFY_LIMIT_PER_WINDOW = 10;

/**
 * Password length accepted at sign-up. The upper bound is bcrypt's 72 BYTES
 * (Supabase hashes with bcrypt and refuses anything longer). Supabase's own
 * password policy must not be stricter than this, or a rejected password would
 * show that an address is new (see SignupRejectedError).
 */
export const SIGNUP_PASSWORD_MIN_LENGTH = 8;
export const SIGNUP_PASSWORD_MAX_BYTES = 72;

/** The shapes an email one-time code may have: digits only, 6 to 10 of them. */
export const EMAIL_CODE_PATTERN = /^\d{6,10}$/;

/** How long a sign-up code is valid, as told to the user, when not configured. */
export const DEFAULT_SIGNUP_CODE_TTL_MINUTES = 60;
