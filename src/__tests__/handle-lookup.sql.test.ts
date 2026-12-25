import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HANDLE_PATTERN } from "../domain/handles";

/*
 * The lookup function is the ONE place another account's profile is read, so its
 * text is pinned: exact equality, three columns, no pattern, narrow privileges.
 * (The hosted suite proves the behaviour against the real database; this guards
 * the file itself, so a pattern match or a wider answer cannot slip in unseen.)
 */

const MIGRATIONS = join(__dirname, "..", "..", "supabase", "migrations");
const sql = readFileSync(
  join(MIGRATIONS, "20261223130000_profile_handle_lookup.sql"),
  "utf8",
);
const schemaSql = readFileSync(
  join(
    __dirname,
    "..",
    "..",
    "prisma",
    "migrations",
    "20261223120000_add_profile_handle",
    "migration.sql",
  ),
  "utf8",
);

/** The SQL with its `--` comments removed, so a word in a comment proves nothing. */
const code = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");

const body = (): string => {
  const match = /\$\$([\s\S]*?)\$\$/.exec(code(sql));

  return match?.[1] ?? "";
};

describe("private.find_person_by_handle (the migration text)", () => {
  it("compares the handle with plain equality: no pattern, no case folding, no distance", () => {
    expect(body()).toMatch(/profile\.handle\s*=\s*target_handle/);
    expect(body()).not.toMatch(
      /\b(?:i?like|similar|regexp_\w+|position|strpos|starts_with|levenshtein|similarity|soundex|metaphone)\b|~|%|\blower\s*\(|\bupper\s*\(\s*(?:profile|target)/i,
    );
    expect(body()).not.toMatch(/\bLIMIT\b|\bOFFSET\b/i);
  });

  it("returns exactly (handle, display_name, is_self)", () => {
    const signature = /RETURNS TABLE \(([^)]*)\)/i.exec(code(sql))?.[1] ?? "";

    expect(signature.replace(/\s+/g, " ").trim()).toBe(
      "handle text, display_name text, is_self boolean",
    );
    expect(body()).toMatch(
      /SELECT found\.handle, found\.display_name, found\.is_self\s+FROM/,
    );
  });

  it("names no column that identifies the account or reaches beyond the three", () => {
    for (const forbidden of [
      "email",
      "profile.id,",
      "traveler.id",
      "owner_id",
      "avatar_url",
      "ingestion_alias",
      "birth_date",
      "nationality",
      "last_name,",
    ]) {
      expect(body(), forbidden).not.toContain(forbidden);
    }
  });

  it("falls back to 'first name + initial of the last name + .', never to the full name", () => {
    expect(body()).toMatch(/NULLIF\(btrim\(profile\.display_name\), ''\)/);
    expect(body()).toMatch(
      /upper\(left\(btrim\(traveler\.last_name\), 1\)\) \|\| '\.'/,
    );
    // The full last name is never concatenated into the answer.
    expect(body()).not.toMatch(/\|\|\s*traveler\.last_name/);
    expect(body()).not.toMatch(/\|\|\s*btrim\(traveler\.last_name\)/);
  });

  it("answers only a signed-in caller, only for an account with a linked traveler, never a nameless row", () => {
    expect(body()).toMatch(/private\.current_account_id\(\) IS NOT NULL/);
    expect(body()).toMatch(
      /JOIN public\.traveler_profiles AS traveler\s+ON traveler\.account_id = profile\.id/,
    );
    expect(body()).toMatch(/WHERE found\.display_name IS NOT NULL/);
  });

  it("is SECURITY DEFINER with an empty search_path, executable by rls_client only", () => {
    const text = code(sql);

    expect(text).toMatch(/SECURITY DEFINER/);
    expect(text).toMatch(/SET search_path = ''/);
    expect(text).toMatch(
      /REVOKE ALL ON FUNCTION private\.find_person_by_handle\(text\)\s+FROM PUBLIC, anon, authenticated;/,
    );
    expect(text).toMatch(
      /GRANT EXECUTE ON FUNCTION private\.find_person_by_handle\(text\) TO rls_client;/,
    );
    expect(text.match(/GRANT EXECUTE/g)).toHaveLength(1);
  });

  it("grants rls_client UPDATE on the handle column only, in the same atomic migration", () => {
    const text = code(sql);

    expect(text).toMatch(/^\s*BEGIN;/m);
    expect(text).toMatch(/^\s*COMMIT;/m);
    expect(text.match(/GRANT UPDATE/g)).toHaveLength(1);
    expect(text).toMatch(
      /GRANT UPDATE \(handle\) ON public\.profiles TO rls_client;/,
    );
  });
});

describe("the profiles.handle schema migration (the file text)", () => {
  it("is nullable, lowercase 3-20 of a-z0-9_ by CHECK, and unique", () => {
    const text = code(schemaSql);

    expect(text).toMatch(/ADD COLUMN\s+"handle" TEXT;/);
    expect(text).not.toMatch(/"handle" TEXT NOT NULL/);
    expect(text).toContain(
      `CHECK ("handle" IS NULL OR "handle" ~ '^[a-z0-9_]{3,20}$')`,
    );
    expect(text).toMatch(
      /CREATE UNIQUE INDEX "profiles_handle_key" ON "profiles"\("handle"\);/,
    );
    // The database repeats the API's own pattern, character for character.
    expect(text).toContain(`"handle" ~ '${HANDLE_PATTERN.source}'`);
    // A plain unique index on a column forced lowercase IS case-insensitive; a
    // functional one would be a second, divergent rule.
    expect(text).not.toMatch(/lower\(/i);
  });
});
