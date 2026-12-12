import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_AUTH_TIMEOUT_MS } from "../constants/auth.constants";
import type { SupabaseAuthClientConfiguration } from "../config/supabase-auth.config";

/**
 * `fetch` that gives up after {@link SUPABASE_AUTH_TIMEOUT_MS}, so a hung
 * identity provider surfaces as "unreachable" instead of hanging the request.
 */
function fetchWithTimeout(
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

/**
 * Creates Supabase clients for the auth proxy.
 *
 * Every call returns a NEW client, used for one request and then dropped. The
 * client is built with the public anon key only, keeps no session in storage
 * and never refreshes by itself, so no session state can carry over from one
 * user's request to another's. The service-role key is not configured here and
 * never will be.
 */
@Injectable()
export class SupabaseAuthClientFactory {
  constructor(private readonly configuration: ConfigService) {}

  create(): ReturnType<typeof createClient> {
    const { anonKey, url } =
      this.configuration.getOrThrow<SupabaseAuthClientConfiguration>(
        "supabaseAuth",
      );

    return createClient(url, anonKey, {
      auth: {
        autoRefreshToken: false,
        detectSessionInUrl: false,
        persistSession: false,
      },
      global: { fetch: fetchWithTimeout },
    });
  }
}
