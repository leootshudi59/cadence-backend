import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { emailConfig } from "../config/email.config";
import { EmailModule } from "../email/email.module";
import { SignupService } from "./signup.service";
import { supabaseAdminConfig } from "./supabase-admin.config";
import { SupabaseAdminClient } from "./supabase-admin-client";

/**
 * Sign-up, and the only module that holds the Supabase service-role key.
 *
 * `SupabaseAdminClient` is a provider here and is deliberately NOT exported, so
 * no other module can inject it; the only export is `SignupService`.
 */
@Module({
  imports: [
    ConfigModule.forFeature(supabaseAdminConfig),
    ConfigModule.forFeature(emailConfig),
    EmailModule,
  ],
  providers: [SupabaseAdminClient, SignupService],
  exports: [SignupService],
})
export class SignupModule {}
