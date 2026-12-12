/**
 * Stands in for SUPABASE_ANON_KEY in test runs whose `.env` has none, so the
 * app can boot (the key is required at startup) in suites that never call
 * Supabase Auth: it is not a credential and nothing accepts it. The hosted
 * auth suite refuses to run on it.
 */
export const OFFLINE_ANON_KEY_PLACEHOLDER =
  "offline-test-anon-key-not-a-credential";

interface AuthTestSource {
  AUTH_TEST_EMAIL?: string | undefined;
  AUTH_TEST_PASSWORD?: string | undefined;
  DATABASE_URL?: string | undefined;
  RLS_CLIENT_PASSWORD?: string | undefined;
  SUPABASE_ANON_KEY?: string | undefined;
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
