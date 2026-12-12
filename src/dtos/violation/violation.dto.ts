import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { dateOnlySchema, uuidSchema } from "../common";

export const violationSeveritySchema = z.enum(["blocking", "warning", "info"]);

/**
 * Where a violation sits on the trip. Dates are local calendar dates in the
 * trip's own time zone; for night rules a date names the night that starts
 * on it.
 */
export const violationAnchorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("date"), date: dateOnlySchema }),
  z.strictObject({
    kind: z.literal("date-range"),
    from: dateOnlySchema,
    to: dateOnlySchema,
  }),
  z.strictObject({ kind: z.literal("booking"), bookingId: uuidSchema }),
]);

export const violationSchema = z.strictObject({
  /** Stable `<family>.<UPPER_SNAKE_NAME>` identifier; never holds a date or id. */
  ruleId: z.string().regex(/^[A-H]\.[A-Z][A-Z0-9_]*$/),
  severity: violationSeveritySchema,
  message: z.string(),
  affectedTravelers: z.array(uuidSchema),
  relatedBookingIds: z.array(uuidSchema),
  suggestion: z.string().optional(),
  anchor: violationAnchorSchema.optional(),
});

export const listTripViolationsParamsSchema = z.strictObject({
  tripId: uuidSchema,
});
export const listTripViolationsResponseSchema = z.array(violationSchema);

export class ListTripViolationsParamsDto extends createZodDto(
  listTripViolationsParamsSchema,
) {}
export class ListTripViolationsResponseDto extends createZodDto(
  listTripViolationsResponseSchema,
) {}

export type ViolationAnchorResponse = z.infer<typeof violationAnchorSchema>;
export type ViolationResponse = z.infer<typeof violationSchema>;
