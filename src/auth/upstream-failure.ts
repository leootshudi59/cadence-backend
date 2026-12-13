import { isAuthError } from "@supabase/supabase-js";

/**
 * Describes a failed Supabase call for a log line, from a fixed vocabulary
 * only: the error's class name and Supabase's HTTP status and error code when
 * it gave them. The error MESSAGE is never included, since it can echo an
 * email address, a password, a code or a token.
 */
export function describeUpstreamFailure(error: unknown): string {
  const name = error instanceof Error ? error.name : "UnknownError";
  const status =
    isAuthError(error) && typeof error.status === "number"
      ? String(error.status)
      : "none";
  const code =
    isAuthError(error) && typeof error.code === "string" ? error.code : "none";

  return `(${name}, status=${status}, code=${code})`;
}
