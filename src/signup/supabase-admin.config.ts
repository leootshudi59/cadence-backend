import { registerAs } from "@nestjs/config";
import { buildAuthConfiguration } from "../config/auth.config";

export interface SupabaseAdminConfiguration {
  /** `https://<project-ref>.supabase.co`, derived from the project's issuer. */
  readonly url: string;
  /**
   * The service-role key: it bypasses Row Level Security and can manage every
   * account. It is read here and in the one provider that receives this
   * configuration, `SupabaseAdminClient`, and nowhere else.
   */
  readonly serviceRoleKey: string;
}

interface SupabaseAdminEnvironment {
  readonly DATABASE_URL?: string | undefined;
  readonly SUPABASE_SERVICE_ROLE_KEY?: string | undefined;
}

/**
 * Builds the settings the admin client needs. The project URL comes from the
 * same `DATABASE_URL` project reference that defines the JWT issuer, so the two
 * can never disagree.
 *
 * @throws Error When `DATABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY` is missing.
 *   The messages name the variable, never its value.
 */
export function buildSupabaseAdminConfiguration(
  environment: SupabaseAdminEnvironment,
): SupabaseAdminConfiguration {
  const {
    DATABASE_URL: databaseUrl,
    SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey,
  } = environment;

  if (databaseUrl === undefined || databaseUrl.length === 0) {
    throw new Error("DATABASE_URL must be configured");
  }

  if (serviceRoleKey === undefined || serviceRoleKey.trim().length === 0) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY must be configured");
  }

  const { issuer } = buildAuthConfiguration(databaseUrl);

  return {
    url: new URL(issuer).origin,
    serviceRoleKey: serviceRoleKey.trim(),
  };
}

export const supabaseAdminConfig = registerAs(
  "supabaseAdmin",
  (): SupabaseAdminConfiguration =>
    buildSupabaseAdminConfiguration({
      DATABASE_URL: process.env["DATABASE_URL"],
      SUPABASE_SERVICE_ROLE_KEY: process.env["SUPABASE_SERVICE_ROLE_KEY"],
    }),
);
