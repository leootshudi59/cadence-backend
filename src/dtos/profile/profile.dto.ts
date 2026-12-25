import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { currencyCodeSchema, utcDateTimeSchema, uuidSchema } from "../common";

export const putProfileBodySchema = z.strictObject({
  displayName: z.string().trim().min(1).max(120),
  avatarUrl: z.url().nullable().optional(),
  locale: z.string().trim().min(2).max(35).default("fr-FR"),
  homeIanaZone: z.string().trim().min(1).max(100).default("Europe/Paris"),
  baseCurrency: currencyCodeSchema.default("EUR"),
});

/**
 * Setting or changing the handle is its own operation (`PUT /profile/handle`),
 * not part of the full replace above. The raw text goes to the service, which
 * normalizes it and answers `HANDLE_INVALID` / `HANDLE_RESERVED` with the field.
 */
export const putHandleBodySchema = z.strictObject({
  handle: z
    .string()
    .describe(
      "3 to 20 characters: lowercase letters, digits and underscores. A leading @ and capitals are accepted and removed.",
    ),
});

export const putProfileResponseSchema = z.strictObject({
  id: uuidSchema,
  email: z.email(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  handle: z
    .string()
    .nullable()
    .describe("The account's handle, or null while it has none."),
  locale: z.string(),
  homeIanaZone: z.string(),
  baseCurrency: currencyCodeSchema,
  createdAt: utcDateTimeSchema,
  updatedAt: utcDateTimeSchema,
});

export const getProfileResponseSchema = putProfileResponseSchema;

export class PutProfileDto extends createZodDto(putProfileBodySchema) {}
export class PutHandleDto extends createZodDto(putHandleBodySchema) {}
export class PutProfileResponseDto extends createZodDto(
  putProfileResponseSchema,
) {}
export class GetProfileResponseDto extends createZodDto(
  getProfileResponseSchema,
) {}
export class ProfileResponseDto extends createZodDto(
  putProfileResponseSchema,
) {}

export type PutProfileBody = z.infer<typeof putProfileBodySchema>;
export type PutHandleBody = z.infer<typeof putHandleBodySchema>;
export type ProfileResponse = z.infer<typeof putProfileResponseSchema>;
