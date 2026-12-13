import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import {
  EMAIL_CODE_PATTERN,
  SIGNUP_PASSWORD_MAX_BYTES,
  SIGNUP_PASSWORD_MIN_LENGTH,
} from "../../constants/auth.constants";
import { utcDateTimeSchema, uuidSchema } from "../common";

const emailSchema = z.string().trim().min(1).max(320).pipe(z.email());

// Input bounds only keep absurd payloads out; they say nothing about password
// strength, because nothing is being created here — an existing password is
// only being checked.
export const loginBodySchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(1024),
});

/**
 * A NEW password, so unlike login's it has a real minimum. The maximum is
 * bcrypt's 72 bytes, counted in bytes because one character can be several.
 */
export const signupBodySchema = z.strictObject({
  email: emailSchema,
  password: z
    .string()
    .min(SIGNUP_PASSWORD_MIN_LENGTH)
    .refine(
      (password) =>
        new TextEncoder().encode(password).length <= SIGNUP_PASSWORD_MAX_BYTES,
      `must be at most ${String(SIGNUP_PASSWORD_MAX_BYTES)} bytes`,
    ),
});

export const resendBodySchema = z.strictObject({ email: emailSchema });

export const verifyBodySchema = z.strictObject({
  email: emailSchema,
  code: z.string().regex(EMAIL_CODE_PATTERN, "must be the emailed digits"),
});

/** Always the same answer, whether or not an email was actually sent. */
export const signupAcceptedResponseSchema = z.strictObject({
  status: z.literal("verification_sent"),
});

export const refreshBodySchema = z.strictObject({
  refreshToken: z.string().min(1).max(4096),
});

export const logoutBodySchema = refreshBodySchema;

export const authSessionResponseSchema = z.strictObject({
  accessToken: z.string(),
  refreshToken: z.string(),
  /** When the access token stops being valid, as a UTC ISO-8601 instant. */
  expiresAt: utcDateTimeSchema,
  user: z.strictObject({
    id: uuidSchema,
    email: z.string(),
  }),
});

export class LoginDto extends createZodDto(loginBodySchema) {}
export class SignupDto extends createZodDto(signupBodySchema) {}
export class ResendDto extends createZodDto(resendBodySchema) {}
export class VerifyDto extends createZodDto(verifyBodySchema) {}
export class RefreshDto extends createZodDto(refreshBodySchema) {}
export class LogoutDto extends createZodDto(logoutBodySchema) {}
export class AuthSessionResponseDto extends createZodDto(
  authSessionResponseSchema,
) {}
export class SignupAcceptedResponseDto extends createZodDto(
  signupAcceptedResponseSchema,
) {}

export type LoginBody = z.infer<typeof loginBodySchema>;
export type SignupBody = z.infer<typeof signupBodySchema>;
export type ResendBody = z.infer<typeof resendBodySchema>;
export type VerifyBody = z.infer<typeof verifyBodySchema>;
export type SignupAcceptedResponse = z.infer<
  typeof signupAcceptedResponseSchema
>;
export type RefreshBody = z.infer<typeof refreshBodySchema>;
export type LogoutBody = z.infer<typeof logoutBodySchema>;
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;
