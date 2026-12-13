import "reflect-metadata";
import { config as loadDotEnv } from "dotenv";
import {
  OFFLINE_ANON_KEY_PLACEHOLDER,
  OFFLINE_EMAIL_FROM_PLACEHOLDER,
  OFFLINE_RESEND_API_KEY_PLACEHOLDER,
  OFFLINE_SERVICE_ROLE_KEY_PLACEHOLDER,
} from "./auth-test-environment";

// Hosted suites decide whether to run before Nest's ConfigModule is created.
// Load local development variables quietly so those skip decisions stay honest.
loadDotEnv({ quiet: true });

// These keys are required at startup, but only the hosted auth and sign-up
// suites ever use them for real. Every other suite that boots the app gets a
// placeholder when `.env` has none; `.env` itself is never read out or changed.
process.env["SUPABASE_ANON_KEY"] ||= OFFLINE_ANON_KEY_PLACEHOLDER;
process.env["SUPABASE_SERVICE_ROLE_KEY"] ||=
  OFFLINE_SERVICE_ROLE_KEY_PLACEHOLDER;
process.env["RESEND_API_KEY"] ||= OFFLINE_RESEND_API_KEY_PLACEHOLDER;
process.env["EMAIL_FROM"] ||= OFFLINE_EMAIL_FROM_PLACEHOLDER;
