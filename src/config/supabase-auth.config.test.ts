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
    EMAIL_FROM: "Cadence <no-reply@example.test>",
    RESEND_API_KEY: "resend-key-value",
    RLS_CLIENT_PASSWORD: "rls-password",
    SUPABASE_ANON_KEY: "anon-key-value",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key-value",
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

  it.each([
    "EMAIL_FROM",
    "RESEND_API_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
  ] as const)(
    "refuses to start without %s, naming it and nothing else secret",
    (name) => {
      for (const value of [undefined, "", "   "]) {
        const run = () => validateEnvironment({ ...valid, [name]: value });

        expect(run).toThrow(new RegExp(name));
        expect(run).toThrow(
          /^(?!.*(service-role-key-value|resend-key-value)).*$/s,
        );
      }
    },
  );

  it("trims the service-role key and the Resend key", () => {
    const environment = validateEnvironment({
      ...valid,
      RESEND_API_KEY: " resend-key-value ",
      SUPABASE_SERVICE_ROLE_KEY: " service-role-key-value ",
    });

    expect(environment.SUPABASE_SERVICE_ROLE_KEY).toBe(
      "service-role-key-value",
    );
    expect(environment.RESEND_API_KEY).toBe("resend-key-value");
  });

  it("defaults the code lifetime to 60 minutes and reads it as a number", () => {
    expect(validateEnvironment(valid).SIGNUP_CODE_TTL_MINUTES).toBe(60);
    expect(
      validateEnvironment({ ...valid, SIGNUP_CODE_TTL_MINUTES: "15" })
        .SIGNUP_CODE_TTL_MINUTES,
    ).toBe(15);
  });

  it.each(["0", "-1", "1.5", "soon", "1441"])(
    "refuses a code lifetime of %j",
    (ttl) => {
      expect(() =>
        validateEnvironment({ ...valid, SIGNUP_CODE_TTL_MINUTES: ttl }),
      ).toThrow(/SIGNUP_CODE_TTL_MINUTES/);
    },
  );
});
