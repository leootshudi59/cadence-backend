import { Inject, Injectable } from "@nestjs/common";
import { type ConfigType } from "@nestjs/config";
import { createClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "../auth/fetch-with-timeout";
import { supabaseAdminConfig } from "./supabase-admin.config";

/**
 * The ONE place the Supabase service-role key is used.
 *
 * It exposes only the Auth Admin API, never the client behind it, so nothing
 * can sign a user in with this key or reach the database with it. It is
 * declared (and not exported) by `SignupModule`, and the only class that
 * injects it is `SignupService`; `eslint.config.mjs` stops any other file from
 * importing it or from naming the key, and `signup.isolation.test.ts` proves
 * the same at runtime.
 *
 * The client keeps no session and never refreshes. The key is never logged,
 * returned or put in an error: nothing in this class writes it anywhere.
 */
@Injectable()
export class SupabaseAdminClient {
  private readonly client: ReturnType<typeof createClient>;

  constructor(
    @Inject(supabaseAdminConfig.KEY)
    configuration: ConfigType<typeof supabaseAdminConfig>,
  ) {
    this.client = createClient(
      configuration.url,
      configuration.serviceRoleKey,
      {
        auth: {
          autoRefreshToken: false,
          detectSessionInUrl: false,
          persistSession: false,
        },
        global: { fetch: fetchWithTimeout },
      },
    );
  }

  /** The Auth Admin API (`generateLink`, `updateUserById`, `deleteUser`, …). */
  get admin(): ReturnType<typeof createClient>["auth"]["admin"] {
    return this.client.auth.admin;
  }
}
