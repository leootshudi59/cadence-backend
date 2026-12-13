import { registerAs } from "@nestjs/config";
import { buildAuthConfiguration } from "./auth.config";

export interface SupabaseAuthClientConfiguration {
  /** `https://<project-ref>.supabase.co`, derived from the project's issuer. */
  readonly url: string;
  /**
   * The public anon key. Never the service-role key: that one is read by a
   * single provider in src/signup, never by the auth proxy.
   */
  readonly anonKey: string;
}

interface SupabaseAuthEnvironment {
  readonly DATABASE_URL?: string | undefined;
  readonly SUPABASE_ANON_KEY?: string | undefined;
}

/**
 * Builds the settings the server-side Supabase Auth client needs. The project
 * URL is derived from the same `DATABASE_URL` project reference that already
 * defines the JWT issuer, so the two can never disagree.
 *
 * @throws Error When `DATABASE_URL` or `SUPABASE_ANON_KEY` is missing.
 */
export function buildSupabaseAuthClientConfiguration(
  environment: SupabaseAuthEnvironment,
): SupabaseAuthClientConfiguration {
  const { DATABASE_URL: databaseUrl, SUPABASE_ANON_KEY: anonKey } = environment;

  if (databaseUrl === undefined || databaseUrl.length === 0) {
    throw new Error("DATABASE_URL must be configured");
  }

  if (anonKey === undefined || anonKey.trim().length === 0) {
    throw new Error("SUPABASE_ANON_KEY must be configured");
  }

  const { issuer } = buildAuthConfiguration(databaseUrl);

  return { url: new URL(issuer).origin, anonKey: anonKey.trim() };
}

export const supabaseAuthConfig = registerAs(
  "supabaseAuth",
  (): SupabaseAuthClientConfiguration =>
    buildSupabaseAuthClientConfiguration({
      DATABASE_URL: process.env["DATABASE_URL"],
      SUPABASE_ANON_KEY: process.env["SUPABASE_ANON_KEY"],
    }),
);
