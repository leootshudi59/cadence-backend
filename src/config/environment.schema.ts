import { z } from "zod";
import { DEFAULT_SIGNUP_CODE_TTL_MINUTES } from "../constants/auth.constants";

const logLevelSchema = z
  .string()
  .trim()
  .min(1)
  .default("error,warn,log")
  .refine(
    (value) =>
      value
        .split(",")
        .map((level) => level.trim())
        .every((level) =>
          ["debug", "error", "fatal", "log", "verbose", "warn"].includes(level),
        ),
    "must contain only Nest log levels",
  );

export const environmentSchema = z
  .object({
    DATABASE_URL: z.string().trim().min(1),
    DIRECT_URL: z.string().trim().min(1).optional(),
    /** The verified sender of sign-up emails, e.g. `Cadence <no-reply@example.com>`. */
    EMAIL_FROM: z.string().trim().min(1),
    LOG_LEVEL: logLevelSchema,
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
    RESEND_API_KEY: z.string().trim().min(1),
    RLS_CLIENT_PASSWORD: z.string().min(1),
    /**
     * What the sign-up email tells the user about the code's lifetime. Supabase
     * decides the real expiry (Auth settings → Email OTP expiration); keep the two
     * equal.
     */
    SIGNUP_CODE_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(DEFAULT_SIGNUP_CODE_TTL_MINUTES),
    SUPABASE_ANON_KEY: z.string().trim().min(1),
    /**
     * Read by exactly one provider, `SupabaseAdminClient` in src/signup; the
     * ESLint rule in eslint.config.mjs keeps every other file away from it.
     */
    SUPABASE_SERVICE_ROLE_KEY: z.string().trim().min(1),
  })
  .passthrough();

export type Environment = z.infer<typeof environmentSchema>;

export function validateEnvironment(
  values: Record<string, unknown>,
): Environment {
  const result = environmentSchema.safeParse(values);

  if (!result.success) {
    const problems = result.error.issues
      .map(
        (issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`,
      )
      .join("; ");
    throw new Error(`Invalid environment configuration: ${problems}`);
  }

  return result.data;
}
