import "reflect-metadata";
import { config as loadDotEnv } from "dotenv";
import { OFFLINE_ANON_KEY_PLACEHOLDER } from "./auth-test-environment";

// Hosted suites decide whether to run before Nest's ConfigModule is created.
// Load local development variables quietly so those skip decisions stay honest.
loadDotEnv({ quiet: true });

// SUPABASE_ANON_KEY is required at startup, but only the hosted auth suite ever
// uses it for real. Every other suite that boots the app gets a placeholder when
// `.env` has none; `.env` itself is never read out or changed.
process.env["SUPABASE_ANON_KEY"] ||= OFFLINE_ANON_KEY_PLACEHOLDER;
