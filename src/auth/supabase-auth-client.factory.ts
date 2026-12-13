import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseAuthClientConfiguration } from "../config/supabase-auth.config";
import { fetchWithTimeout } from "./fetch-with-timeout";

/**
 * Creates Supabase clients for the auth proxy.
 *
 * Every call returns a NEW client, used for one request and then dropped. The
 * client is built with the public anon key only, keeps no session in storage
 * and never refreshes by itself, so no session state can carry over from one
 * user's request to another's. The service-role key is not configured here and
 * never will be: the one provider allowed to hold it is `SupabaseAdminClient`
 * in src/signup.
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
