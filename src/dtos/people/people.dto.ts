import { createZodDto } from "nestjs-zod";
import { z } from "zod";

/**
 * What an exact handle lookup may tell a stranger: the handle, a short name and
 * whether it is the caller's own. Never an id, an email or anything else; the
 * strict schema fails the response if a field is ever added by accident.
 */
export const personByHandleResponseSchema = z.strictObject({
  handle: z.string().describe("The handle looked up, normalized."),
  displayName: z
    .string()
    .describe(
      'The name the account chose, else its first name and the initial of its last one ("Marie D.").',
    ),
  isSelf: z.boolean().describe("True when the handle is the caller's own."),
});

export class PersonByHandleResponseDto extends createZodDto(
  personByHandleResponseSchema,
) {}

export type PersonByHandleResponse = z.infer<
  typeof personByHandleResponseSchema
>;
