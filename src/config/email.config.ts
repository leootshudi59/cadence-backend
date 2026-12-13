import { registerAs } from "@nestjs/config";
import { DEFAULT_SIGNUP_CODE_TTL_MINUTES } from "../constants/auth.constants";

export interface EmailConfiguration {
  /** The email provider's API key (Resend). Never logged or returned. */
  readonly apiKey: string;
  /** The sender address the provider has verified. */
  readonly from: string;
  /** What a sign-up email tells the user about the code's lifetime. */
  readonly signupCodeTtlMinutes: number;
}

interface EmailEnvironment {
  readonly EMAIL_FROM?: string | undefined;
  readonly RESEND_API_KEY?: string | undefined;
  readonly SIGNUP_CODE_TTL_MINUTES?: string | undefined;
}

/**
 * Builds the settings the email sender needs.
 *
 * @throws Error When `RESEND_API_KEY` or `EMAIL_FROM` is missing, or the code
 *   lifetime is not a whole number of minutes.
 */
export function buildEmailConfiguration(
  environment: EmailEnvironment,
): EmailConfiguration {
  const apiKey = environment.RESEND_API_KEY?.trim() ?? "";
  const from = environment.EMAIL_FROM?.trim() ?? "";

  if (apiKey.length === 0) {
    throw new Error("RESEND_API_KEY must be configured");
  }

  if (from.length === 0) {
    throw new Error("EMAIL_FROM must be configured");
  }

  const rawTtl = environment.SIGNUP_CODE_TTL_MINUTES?.trim();
  const signupCodeTtlMinutes =
    rawTtl === undefined || rawTtl.length === 0
      ? DEFAULT_SIGNUP_CODE_TTL_MINUTES
      : Number(rawTtl);

  if (!Number.isInteger(signupCodeTtlMinutes) || signupCodeTtlMinutes < 1) {
    throw new Error(
      "SIGNUP_CODE_TTL_MINUTES must be a whole number of minutes",
    );
  }

  return { apiKey, from, signupCodeTtlMinutes };
}

export const emailConfig = registerAs("email", (): EmailConfiguration =>
  buildEmailConfiguration({
    EMAIL_FROM: process.env["EMAIL_FROM"],
    RESEND_API_KEY: process.env["RESEND_API_KEY"],
    SIGNUP_CODE_TTL_MINUTES: process.env["SIGNUP_CODE_TTL_MINUTES"],
  }),
);
