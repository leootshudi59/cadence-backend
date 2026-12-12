import { describe, expect, it } from "vitest";
import { validateEnvironment } from "./environment.schema";
import { buildSupabaseAuthClientConfiguration } from "./supabase-auth.config";

const projectRef = "abcdefghijklmnopqrst";
const databaseUrl = `postgresql://postgres.${projectRef}:privileged@aws-0-eu.pooler.supabase.com:6543/postgres`;

describe("buildSupabaseAuthClientConfiguration", () => {
  it("derives the project URL from the same project reference as the JWT issuer", () => {
    expect(
      buildSupabaseAuthClientConfiguration({
        DATABASE_URL: databaseUrl,
        SUPABASE_ANON_KEY: "anon",
      }),
    ).toEqual({ url: `https://${projectRef}.supabase.co`, anonKey: "anon" });
  });

  it("trims the anon key", () => {
    expect(
      buildSupabaseAuthClientConfiguration({
        DATABASE_URL: databaseUrl,
        SUPABASE_ANON_KEY: "  anon  ",
      }).anonKey,
    ).toBe("anon");
  });

  it.each([undefined, "", "   "])("requires the anon key (%j)", (anonKey) => {
    expect(() =>
      buildSupabaseAuthClientConfiguration({
        DATABASE_URL: databaseUrl,
        SUPABASE_ANON_KEY: anonKey,
      }),
    ).toThrow("SUPABASE_ANON_KEY must be configured");
  });

  it("requires the database URL it derives the project from", () => {
    expect(() =>
      buildSupabaseAuthClientConfiguration({ SUPABASE_ANON_KEY: "anon" }),
    ).toThrow("DATABASE_URL must be configured");
  });

  it("refuses a database URL that is not this project's Supabase database", () => {
    expect(() =>
      buildSupabaseAuthClientConfiguration({
        DATABASE_URL: "postgresql://user:pw@localhost:5432/app",
        SUPABASE_ANON_KEY: "anon",
      }),
    ).toThrow(/Supabase database/);
  });
});

describe("startup environment validation", () => {
  const valid = {
    DATABASE_URL: databaseUrl,
    RLS_CLIENT_PASSWORD: "rls-password",
    SUPABASE_ANON_KEY: "anon-key-value",
  };

  it("accepts a complete environment and trims the key", () => {
    expect(
      validateEnvironment({ ...valid, SUPABASE_ANON_KEY: " anon-key-value " })
        .SUPABASE_ANON_KEY,
    ).toBe("anon-key-value");
  });

  it.each([undefined, "", "   "])(
    "refuses to start without SUPABASE_ANON_KEY (%j), naming the key",
    (anonKey) => {
      expect(() =>
        validateEnvironment({ ...valid, SUPABASE_ANON_KEY: anonKey }),
      ).toThrow(/SUPABASE_ANON_KEY/);
    },
  );

  it("never repeats a configured value in its error", () => {
    expect(() =>
      validateEnvironment({
        ...valid,
        RLS_CLIENT_PASSWORD: "",
        SUPABASE_ANON_KEY: "",
      }),
    ).toThrow(/^(?!.*anon-key-value).*$/s);
  });
});
