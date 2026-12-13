import { describe, expect, it } from "vitest";
import { buildSupabaseAdminConfiguration } from "./supabase-admin.config";

const projectRef = "abcdefghijklmnopqrst";
const databaseUrl = `postgresql://postgres.${projectRef}:privileged@aws-0-eu.pooler.supabase.com:6543/postgres`;
const KEY = "service-role-canary-key-3e90";

describe("buildSupabaseAdminConfiguration", () => {
  it("derives the project URL from the same project reference as the JWT issuer", () => {
    expect(
      buildSupabaseAdminConfiguration({
        DATABASE_URL: databaseUrl,
        SUPABASE_SERVICE_ROLE_KEY: KEY,
      }),
    ).toEqual({
      url: `https://${projectRef}.supabase.co`,
      serviceRoleKey: KEY,
    });
  });

  it("trims the key", () => {
    expect(
      buildSupabaseAdminConfiguration({
        DATABASE_URL: databaseUrl,
        SUPABASE_SERVICE_ROLE_KEY: `  ${KEY}  `,
      }).serviceRoleKey,
    ).toBe(KEY);
  });

  it.each([undefined, "", "   "])(
    "requires the service-role key (%j), naming the variable only",
    (key) => {
      expect(() =>
        buildSupabaseAdminConfiguration({
          DATABASE_URL: databaseUrl,
          SUPABASE_SERVICE_ROLE_KEY: key,
        }),
      ).toThrow("SUPABASE_SERVICE_ROLE_KEY must be configured");
    },
  );

  it("requires the database URL it derives the project from", () => {
    expect(() =>
      buildSupabaseAdminConfiguration({ SUPABASE_SERVICE_ROLE_KEY: KEY }),
    ).toThrow("DATABASE_URL must be configured");
  });

  it("refuses a database URL that is not this project's Supabase database, without echoing the key", () => {
    let message = "";

    try {
      buildSupabaseAdminConfiguration({
        DATABASE_URL: "postgresql://user:pw@localhost:5432/app",
        SUPABASE_SERVICE_ROLE_KEY: KEY,
      });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toMatch(/Supabase database/);
    expect(message).not.toContain(KEY);
  });
});
