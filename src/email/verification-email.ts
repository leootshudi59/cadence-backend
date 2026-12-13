import { EMAIL_CODE_PATTERN } from "../constants/auth.constants";
import type { EmailMessage } from "./email-sender";

export const VERIFICATION_EMAIL_SUBJECT = "Your Cadence verification code";

/**
 * The sign-up email: the code and when it stops working, in plain text and in
 * simple HTML. It holds no link of any kind — the user types the code into the
 * app — so there is nothing to click and nothing that points at Supabase.
 *
 * @throws Error When `code` is not digits only. The code goes into HTML, so
 *   anything else is refused rather than escaped, and the message never repeats
 *   the value.
 */
export function buildVerificationEmail(input: {
  readonly to: string;
  readonly code: string;
  readonly expiresInMinutes: number;
}): EmailMessage {
  if (!EMAIL_CODE_PATTERN.test(input.code)) {
    throw new Error("Verification code must be 6 to 10 digits");
  }

  const lifetime =
    input.expiresInMinutes === 1
      ? "1 minute"
      : `${String(input.expiresInMinutes)} minutes`;

  const text = [
    `Your Cadence verification code is ${input.code}.`,
    "",
    `It expires in ${lifetime}. Enter it in the Cadence app to finish creating your account.`,
    "",
    "If you did not try to create a Cadence account, you can ignore this email.",
    "",
  ].join("\n");

  const html = [
    "<!doctype html>",
    '<html><body style="font-family: sans-serif; color: #1f2933;">',
    "<p>Your Cadence verification code is:</p>",
    `<p style="font-size: 28px; font-weight: bold; letter-spacing: 6px;">${input.code}</p>`,
    `<p>It expires in ${lifetime}. Enter it in the Cadence app to finish creating your account.</p>`,
    "<p>If you did not try to create a Cadence account, you can ignore this email.</p>",
    "</body></html>",
  ].join("\n");

  return { to: input.to, subject: VERIFICATION_EMAIL_SUBJECT, text, html };
}
