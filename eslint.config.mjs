// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import eslintConfigPrettier from "eslint-config-prettier";

// The Supabase service-role key bypasses Row Level Security and can manage every
// account. Exactly one provider reads it (SupabaseAdminClient, src/signup) and
// only SignupService may inject that provider. These two rules keep every other
// file from importing the client or its config, or even naming the key.
const SERVICE_ROLE_IMPORT_PATTERN = {
  group: ["**/supabase-admin-client", "**/supabase-admin.config"],
  message:
    "The Supabase service-role key and its admin client belong to src/signup only: only SignupService may use them.",
};
const SERVICE_ROLE_KEY_SYNTAX = [
  "Literal[value=/SUPABASE_SERVICE_ROLE_KEY/]",
  "TemplateElement[value.raw=/SUPABASE_SERVICE_ROLE_KEY/]",
  "Identifier[name='SUPABASE_SERVICE_ROLE_KEY']",
].map((selector) => ({
  selector,
  message:
    "SUPABASE_SERVICE_ROLE_KEY may be named only in src/signup and the environment schema.",
}));
// Tests may build their own fixtures and read the environment; nothing else
// outside src/signup may touch the key.
const SERVICE_ROLE_EXEMPT_FILES = [
  "src/signup/**",
  "src/**/*.test.ts",
  "src/__tests__/**",
];

// One import pattern per layer src/domain must never reach: the layer's files
// (`**/<layer>/**`) and its directory itself, written relative from the three
// depths src/domain uses (`../`, `../../`, `../../../`).
function domainMustNotImportLayer(layer, reason) {
  return {
    group: [
      `**/${layer}/**`,
      ...["../", "../../", "../../../"].flatMap((up) => [
        `${up}${layer}`,
        `${up}${layer}/*`,
      ]),
    ],
    message: `src/domain must not import from src/${layer} — ${reason}`,
  };
}

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/.turbo/**",
      "**/node_modules/**",
      "**/coverage/**",
      "src/generated/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // Root-level tooling config files (vitest.config.ts, etc.) live
        // outside tsconfig.json's "include" — give them a one-off default
        // project instead of requiring every such file to be added there.
        projectService: {
          allowDefaultProject: ["*.config.{js,mjs,cjs,ts}", "prisma/*.ts"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // All date handling lives in src/domain/time; the lint exception for
    // that module is declared below.
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "Date",
          message:
            "Use the date helpers in src/domain/time instead of the global Date.",
        },
      ],
    },
  },
  {
    // src/domain/time is the one place allowed to touch the global Date
    // (e.g. to capture "now") — everything else, including the rest of the
    // rules engine, must receive an Instant instead of reading the clock.
    files: ["src/domain/time/**/*.ts", "prisma/**/*.ts"],
    rules: {
      "no-restricted-globals": "off",
    },
  },
  {
    files: ["src/**/*.ts"],
    ignores: SERVICE_ROLE_EXEMPT_FILES,
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [SERVICE_ROLE_IMPORT_PATTERN] },
      ],
    },
  },
  {
    // The Zod environment schema must list the key to require it at startup.
    files: ["src/**/*.ts"],
    ignores: [...SERVICE_ROLE_EXEMPT_FILES, "src/config/environment.schema.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...SERVICE_ROLE_KEY_SYNTAX],
    },
  },
  {
    // src/domain is PURE business logic: no I/O, no Prisma, no Nest/Express, no
    // Node builtins, and it must never reach sideways into src/repositories
    // (repositories depend on domain, never the other way around).
    files: ["src/domain/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            // This block replaces the rule for src/domain, so the
            // service-role restriction is repeated here.
            SERVICE_ROLE_IMPORT_PATTERN,
            {
              group: [
                "@prisma/client",
                "@prisma/client/*",
                "prisma",
                ".prisma/*",
              ],
              message:
                "src/domain must not depend on Prisma — that belongs in src/repositories.",
            },
            {
              group: ["@supabase/*"],
              message:
                "src/domain must not depend on the Supabase SDK — calling Supabase belongs in src/auth and src/services.",
            },
            {
              group: ["**/email/**", "**/signup/**"],
              message:
                "src/domain must not depend on the email or sign-up infrastructure — those belong in src/email and src/signup.",
            },
            {
              group: ["@nestjs/*", "express", "express/*"],
              message:
                "src/domain must not depend on NestJS or Express — it is pure business logic with no I/O.",
            },
            // The layers ABOVE the domain: they depend on it, never the other way
            // around (a file or a whole directory, from any depth of src/domain).
            domainMustNotImportLayer(
              "repositories",
              "repositories depend on domain, never the other way around.",
            ),
            domainMustNotImportLayer(
              "services",
              "services depend on domain, never the other way around.",
            ),
            domainMustNotImportLayer(
              "controllers",
              "controllers depend on domain, never the other way around.",
            ),
            domainMustNotImportLayer(
              "modules",
              "modules depend on domain, never the other way around.",
            ),
            {
              group: [
                "node:*",
                "fs",
                "fs/*",
                "path",
                "path/*",
                "crypto",
                "http",
                "http/*",
                "os",
                "os/*",
              ],
              message: "src/domain must stay pure — no Node builtins here.",
            },
          ],
        },
      ],
    },
  },
  eslintConfigPrettier,
);
