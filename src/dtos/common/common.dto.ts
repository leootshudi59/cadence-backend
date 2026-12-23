import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import {
  describeErrorCodes,
  ERROR_CODES,
  type ErrorCode,
} from "../../domain/errors";

export const uuidSchema = z.uuid();
export const countryCodeSchema = z.string().regex(/^[A-Z]{2}$/);
export const currencyCodeSchema = z.string().regex(/^[A-Z]{3}$/);
export const iataCodeSchema = z.string().regex(/^[A-Z]{3}$/);
export const dateOnlySchema = z.iso.date();
export const localDateTimeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/);
export const timeOnlySchema = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/);
export const utcDateTimeSchema = z.iso.datetime({ offset: true });

export const errorResponseSchema = z.strictObject({
  /** The human text. Kept for compatibility: branch on `code`, never on this. */
  error: z.string(),
  /**
   * A stable UPPER_SNAKE_CASE reason to branch on, present only on the errors
   * that have one (400, 403, 404, 409 and 422 outside `/auth`; 401, 429, 503
   * and 5xx never carry one). The list lives in
   * `domain/errors/error-codes.ts` and is written into the OpenAPI description.
   */
  code: z
    .enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]])
    .describe(
      `A stable reason to branch on. The codes:\n${describeErrorCodes()}`,
    )
    .optional(),
  /**
   * A path from the request body root (`schedule.start.location.iataCode`,
   * `details.segments[0].departure.local`) when ONE input is at fault.
   */
  field: z
    .string()
    .describe(
      "A path from the request body root when one input is at fault, such as `schedule.start.location.iataCode`.",
    )
    .optional(),
});

export const deleteResponseSchema = z.strictObject({
  deleted: z.literal(true),
});

export const healthResponseSchema = z.object({
  ok: z.literal(true),
  at: z.iso.datetime(),
});

export const openApiDocumentSchema = z.record(z.string(), z.unknown());

export class ErrorResponseDto extends createZodDto(errorResponseSchema) {}
export class HealthResponseDto extends createZodDto(healthResponseSchema) {}
export class OpenApiDocumentResponseDto extends createZodDto(
  openApiDocumentSchema,
) {}

export type ErrorResponse = z.infer<typeof errorResponseSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type OpenApiDocumentResponse = z.infer<typeof openApiDocumentSchema>;
