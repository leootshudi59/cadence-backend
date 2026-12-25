import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { deleteResponseSchema, uuidSchema } from "../common";

/**
 * A connection is asked for by the other person's EXACT handle, as typed: the
 * service normalizes it (trimmed, a leading @ removed, lowercased) and a
 * malformed, reserved or unknown handle is the same `404 HANDLE_NOT_FOUND`.
 */
export const postConnectionBodySchema = z.strictObject({
  handle: z
    .string()
    .describe(
      "The other person's exact handle. A leading @ and capitals are accepted and removed.",
    ),
});

export const connectionParamsSchema = z.strictObject({
  connectionId: uuidSchema,
});

export const connectionStatusSchema = z.enum(["PENDING", "ACCEPTED"]);

/**
 * The OTHER person of one connection, exactly these three fields: never an
 * account id, an email or anything from their profile or travelers. The strict
 * schema fails a response that ever carries one more.
 */
export const connectionPersonSchema = z.strictObject({
  connectionId: uuidSchema,
  handle: z.string().describe("The other person's handle."),
  displayName: z
    .string()
    .describe(
      'The name the other person chose, else their first name and the initial of their last one ("Marie D.").',
    ),
});

export const getConnectionsResponseSchema = z.strictObject({
  cadencers: z
    .array(connectionPersonSchema)
    .describe("People who accepted, or whose request you accepted."),
  incoming: z
    .array(connectionPersonSchema)
    .describe("Requests addressed to you, waiting for your answer."),
  outgoing: z
    .array(connectionPersonSchema)
    .describe("Requests you sent, waiting for the other person's answer."),
});

/** A connection with its state, as the request and accept routes answer it. */
export const connectionStateResponseSchema = z.strictObject({
  ...connectionPersonSchema.shape,
  status: connectionStatusSchema.describe(
    "PENDING: a request was sent. ACCEPTED: the two of you are Cadencers (also the answer when the other person had already asked you).",
  ),
});

export const deleteConnectionResponseSchema = deleteResponseSchema;

export class PostConnectionDto extends createZodDto(postConnectionBodySchema) {}
export class ConnectionParamsDto extends createZodDto(connectionParamsSchema) {}
export class GetConnectionsResponseDto extends createZodDto(
  getConnectionsResponseSchema,
) {}
export class ConnectionStateResponseDto extends createZodDto(
  connectionStateResponseSchema,
) {}
export class DeleteConnectionResponseDto extends createZodDto(
  deleteConnectionResponseSchema,
) {}

export type GetConnectionsResponse = z.infer<
  typeof getConnectionsResponseSchema
>;
export type ConnectionPersonResponse = z.infer<typeof connectionPersonSchema>;
export type ConnectionStateResponse = z.infer<
  typeof connectionStateResponseSchema
>;
export type DeleteConnectionResponse = z.infer<
  typeof deleteConnectionResponseSchema
>;
