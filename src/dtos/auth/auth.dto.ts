import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { utcDateTimeSchema, uuidSchema } from "../common";

// Input bounds only keep absurd payloads out; they say nothing about password
// strength, because nothing is being created here — an existing password is
// only being checked.
export const loginBodySchema = z.strictObject({
  email: z.string().trim().min(1).max(320).pipe(z.email()),
  password: z.string().min(1).max(1024),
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
export class RefreshDto extends createZodDto(refreshBodySchema) {}
export class LogoutDto extends createZodDto(logoutBodySchema) {}
export class AuthSessionResponseDto extends createZodDto(
  authSessionResponseSchema,
) {}

export type LoginBody = z.infer<typeof loginBodySchema>;
export type RefreshBody = z.infer<typeof refreshBodySchema>;
export type LogoutBody = z.infer<typeof logoutBodySchema>;
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;
