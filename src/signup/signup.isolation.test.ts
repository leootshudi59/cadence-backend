import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Injectable, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignupModule } from "./signup.module";
import { SignupService } from "./signup.service";
import { SupabaseAdminClient } from "./supabase-admin-client";

/*
 * The service-role key bypasses Row Level Security and can manage every
 * account, so exactly one provider holds it and only SignupService may use that
 * provider. ESLint stops the imports at lint time (see eslint.config.mjs); this
 * file proves the same at runtime and by scanning the sources.
 */

@Injectable()
class Intruder {
  constructor(readonly client: SupabaseAdminClient) {}
}

@Module({ imports: [SignupModule], providers: [Intruder] })
class IntruderModule {}

@Injectable()
class LegitimateConsumer {
  constructor(readonly signup: SignupService) {}
}

@Module({ imports: [SignupModule], providers: [LegitimateConsumer] })
class LegitimateModule {}

describe("service-role isolation (runtime)", () => {
  beforeEach(() => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://postgres.abcdefghijklmnopqrst:placeholder@placeholder-host.pooler.supabase.com:6543/postgres",
    );
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "isolation-test-service-role-key");
    vi.stubEnv("RESEND_API_KEY", "isolation-test-resend-key");
    vi.stubEnv("EMAIL_FROM", "Cadence <isolation@example.test>");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lets another module inject SignupService (the control)", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ ignoreEnvFile: true }),
        LegitimateModule,
      ],
    }).compile();

    expect(moduleRef.get(LegitimateConsumer).signup).toBeInstanceOf(
      SignupService,
    );
    await moduleRef.close();
  });

  it("refuses to inject SupabaseAdminClient into any module outside SignupModule", async () => {
    await expect(
      Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ ignoreEnvFile: true }),
          IntruderModule,
        ],
      }).compile(),
    ).rejects.toThrow(
      /Nest can't resolve dependencies of the Intruder.*SupabaseAdminClient/s,
    );
  });

  it("declares the admin client in SignupModule without exporting it", () => {
    const metadata = (key: string): unknown[] =>
      (Reflect.getMetadata(key, SignupModule) as unknown[] | undefined) ?? [];

    expect(metadata("providers")).toContain(SupabaseAdminClient);
    expect(metadata("exports")).toEqual([SignupService]);
  });
});

const SRC = join(__dirname, "..");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith("._")) return [];

    const path = join(directory, entry.name);

    if (entry.isDirectory()) return sourceFiles(path);

    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** Production sources: no tests, no test helpers. */
const productionFiles = sourceFiles(SRC).filter((file) => {
  const path = relative(SRC, file).split("\\").join("/");

  return (
    !path.endsWith(".test.ts") &&
    !path.startsWith("__tests__/") &&
    !path.includes("/testing/")
  );
});

/** Code only: comments may explain the rule without breaking it. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function filesContaining(pattern: RegExp): string[] {
  return productionFiles
    .filter((file) => pattern.test(withoutComments(readFileSync(file, "utf8"))))
    .map((file) => relative(SRC, file).split("\\").join("/"))
    .sort();
}

describe("service-role isolation (sources)", () => {
  it("scans a meaningful set of files", () => {
    expect(productionFiles.length).toBeGreaterThan(50);
  });

  it("names the key only in the Zod schema and in the one config that reads it", () => {
    expect(filesContaining(/SUPABASE_SERVICE_ROLE_KEY/)).toEqual([
      "config/environment.schema.ts",
      "signup/supabase-admin.config.ts",
    ]);
  });

  it("reads the key from the environment in one file only", () => {
    expect(
      filesContaining(/process\.env\[\s*["']SUPABASE_SERVICE_ROLE_KEY["']/),
    ).toEqual(["signup/supabase-admin.config.ts"]);
  });

  it("refers to the admin client only inside src/signup", () => {
    expect(filesContaining(/SupabaseAdminClient/)).toEqual([
      "signup/signup.module.ts",
      "signup/signup.service.ts",
      "signup/supabase-admin-client.ts",
    ]);
  });

  it("imports the admin config only from the admin client and the sign-up module", () => {
    expect(filesContaining(/supabase-admin\.config/)).toEqual([
      "signup/signup.module.ts",
      "signup/supabase-admin-client.ts",
    ]);
  });

  it("uses the admin client in exactly one class: SignupService", () => {
    expect(filesContaining(/\badmin\.(generateLink|updateUserById)/)).toEqual([
      "signup/signup.service.ts",
    ]);
    expect(filesContaining(/\.auth\.admin\b/)).toEqual([
      "signup/supabase-admin-client.ts",
    ]);
  });
});
