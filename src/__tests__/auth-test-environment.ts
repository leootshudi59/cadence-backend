/**
 * Stands in for SUPABASE_ANON_KEY in test runs whose `.env` has none, so the
 * app can boot (the key is required at startup) in suites that never call
 * Supabase Auth: it is not a credential and nothing accepts it. The hosted
 * auth suite refuses to run on it.
 */
export const OFFLINE_ANON_KEY_PLACEHOLDER =
  "offline-test-anon-key-not-a-credential";

/** The same idea for the service-role key, which only the sign-up suites use. */
export const OFFLINE_SERVICE_ROLE_KEY_PLACEHOLDER =
  "offline-test-service-role-key-not-a-credential";

/** The same idea for the Resend API key and the sender address. */
export const OFFLINE_RESEND_API_KEY_PLACEHOLDER =
  "offline-test-resend-key-not-a-credential";
export const OFFLINE_EMAIL_FROM_PLACEHOLDER =
  "Cadence Offline Test <offline@invalid.test>";

interface AuthTestSource {
  AUTH_TEST_EMAIL?: string | undefined;
  AUTH_TEST_INBOX?: string | undefined;
  AUTH_TEST_PASSWORD?: string | undefined;
  DATABASE_URL?: string | undefined;
  EMAIL_FROM?: string | undefined;
  RESEND_API_KEY?: string | undefined;
  RLS_CLIENT_PASSWORD?: string | undefined;
  SUPABASE_ANON_KEY?: string | undefined;
  SUPABASE_SERVICE_ROLE_KEY?: string | undefined;
}

/**
 * Whether the hosted auth suite can run: a real database, a real anon key (not
 * the placeholder) and the dev test account's email and password.
 */
export function hasAuthTestEnvironment(
  environment: AuthTestSource = process.env,
): boolean {
  const anonKey = environment.SUPABASE_ANON_KEY;

  return Boolean(
    environment.DATABASE_URL &&
    environment.RLS_CLIENT_PASSWORD &&
    anonKey &&
    anonKey !== OFFLINE_ANON_KEY_PLACEHOLDER &&
    environment.AUTH_TEST_EMAIL &&
    environment.AUTH_TEST_PASSWORD,
  );
}

/**
 * Whether the hosted sign-up suite can run: a real database, real anon and
 * service-role keys (not the placeholders), and the dev account's email, whose
 * domain the throwaway test addresses reuse (Supabase refuses domains it cannot
 * deliver to).
 */
export function hasSignupTestEnvironment(
  environment: AuthTestSource = process.env,
): boolean {
  const anonKey = environment.SUPABASE_ANON_KEY;
  const serviceRoleKey = environment.SUPABASE_SERVICE_ROLE_KEY;

  return Boolean(
    environment.DATABASE_URL &&
    environment.RLS_CLIENT_PASSWORD &&
    anonKey &&
    anonKey !== OFFLINE_ANON_KEY_PLACEHOLDER &&
    serviceRoleKey &&
    serviceRoleKey !== OFFLINE_SERVICE_ROLE_KEY_PLACEHOLDER &&
    environment.AUTH_TEST_EMAIL,
  );
}

/**
 * Whether the one real-email test can run: everything the sign-up suite needs,
 * plus a real Resend key and sender (not the placeholders) and an inbox the
 * owner will check.
 */
export function hasLiveEmailTestEnvironment(
  environment: AuthTestSource = process.env,
): boolean {
  const resendKey = environment.RESEND_API_KEY;
  const from = environment.EMAIL_FROM;

  return Boolean(
    hasSignupTestEnvironment(environment) &&
    resendKey &&
    resendKey !== OFFLINE_RESEND_API_KEY_PLACEHOLDER &&
    from &&
    from !== OFFLINE_EMAIL_FROM_PLACEHOLDER &&
    environment.AUTH_TEST_INBOX,
  );
}
