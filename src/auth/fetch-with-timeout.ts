import { SUPABASE_AUTH_TIMEOUT_MS } from "../constants/auth.constants";

/**
 * `fetch` that gives up after {@link SUPABASE_AUTH_TIMEOUT_MS}, so a hung
 * identity provider surfaces as "unreachable" instead of hanging the request.
 * The caller's own abort signal still applies.
 */
export function fetchWithTimeout(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): ReturnType<typeof fetch> {
  const timeout = AbortSignal.timeout(SUPABASE_AUTH_TIMEOUT_MS);

  return fetch(input, {
    ...init,
    signal:
      init?.signal === undefined || init.signal === null
        ? timeout
        : AbortSignal.any([init.signal, timeout]),
  });
}
