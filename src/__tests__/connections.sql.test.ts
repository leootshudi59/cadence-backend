import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The connections table and its two functions are where one account reaches
 * another, so the migration text is pinned: who may do what to a row, the rules
 * the database keeps itself, exact equality in the function that finds a person,
 * three columns of the other person and nothing else, narrow privileges, and NO
 * change to any other table's access (being Cadencers opens nothing). The hosted
 * suite proves the behaviour against the real database; this guards the files.
 */

const ROOT = join(__dirname, "..", "..");
const tableSql = readFileSync(
  join(
    ROOT,
    "prisma",
    "migrations",
    "20261225120000_add_connections",
    "migration.sql",
  ),
  "utf8",
);
const policySql = readFileSync(
  join(
    ROOT,
    "supabase",
    "migrations",
    "20261225130000_connections_rls_and_functions.sql",
  ),
  "utf8",
);
const prismaSchema = readFileSync(
  join(ROOT, "prisma", "schema.prisma"),
  "utf8",
);

/** The SQL with its `--` comments removed, so a word in a comment proves nothing. */
const code = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
const flat = (text: string): string => code(text).replace(/\s+/g, " ").trim();

const functionBody = (name: string): string => {
  const pattern = new RegExp(
    `FUNCTION private\\.${name}\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`,
  );

  return pattern.exec(code(policySql))?.[1] ?? "";
};

describe("the connections table (Prisma migration)", () => {
  it("has exactly the columns of a connection between two accounts", () => {
    const create = /CREATE TABLE "connections" \(([\s\S]*?)\n\);/.exec(
      code(tableSql),
    )?.[1];
    const columns = [...(create ?? "").matchAll(/^\s*"(\w+)" /gm)].map(
      (match) => match[1],
    );

    expect(columns).toEqual([
      "id",
      "requester_id",
      "addressee_id",
      "status",
      "created_at",
      "responded_at",
    ]);
  });

  it("only knows PENDING and ACCEPTED (a declined request is deleted, never kept)", () => {
    expect(flat(tableSql)).toContain(
      `CREATE TYPE "ConnectionStatus" AS ENUM ('PENDING', 'ACCEPTED')`,
    );
  });

  it("points both parties at accounts (profiles), deleted with the account", () => {
    for (const column of ["requester_id", "addressee_id"]) {
      expect(flat(tableSql)).toContain(
        `FOREIGN KEY ("${column}") REFERENCES "profiles"("id") ON DELETE CASCADE`,
      );
    }
  });

  it("refuses a connection with oneself in the database itself", () => {
    expect(flat(tableSql)).toContain(
      `CHECK ("requester_id" <> "addressee_id")`,
    );
  });

  it("allows ONE row per unordered pair, whoever asked", () => {
    expect(flat(tableSql)).toContain(
      `CREATE UNIQUE INDEX "connections_pair_key" ON "connections" (LEAST("requester_id", "addressee_id"), GREATEST("requester_id", "addressee_id"))`,
    );
  });

  it("keeps the response time consistent with the status", () => {
    expect(flat(tableSql)).toContain(
      `CHECK ( ("status" = 'PENDING' AND "responded_at" IS NULL) OR ("status" = 'ACCEPTED' AND "responded_at" IS NOT NULL) )`,
    );
  });

  it("enables AND forces Row Level Security in the same script that creates the table", () => {
    expect(flat(tableSql)).toContain(
      `ALTER TABLE "connections" ENABLE ROW LEVEL SECURITY`,
    );
    expect(flat(tableSql)).toContain(
      `ALTER TABLE "connections" FORCE ROW LEVEL SECURITY`,
    );
  });

  it("changes nothing but the connections table and its enum", () => {
    const statements = code(tableSql)
      .split(";")
      .map((statement) => statement.replace(/\s+/g, " ").trim())
      .filter((statement) => statement !== "");

    for (const statement of statements) {
      const touchesOnlyConnections =
        /^CREATE TYPE "ConnectionStatus"/.test(statement) ||
        /^CREATE TABLE "connections"/.test(statement) ||
        /^CREATE (?:UNIQUE )?INDEX "connections_\w+" ON "connections"/.test(
          statement,
        ) ||
        /^ALTER TABLE "connections" /.test(statement);

      expect(touchesOnlyConnections, statement).toBe(true);
    }
  });

  it("is the model schema.prisma declares", () => {
    expect(prismaSchema).toMatch(
      /model Connection \{[\s\S]*?@@map\("connections"\)/,
    );
    expect(prismaSchema).toMatch(
      /enum ConnectionStatus \{\s*PENDING\s*ACCEPTED\s*\}/,
    );
  });
});

describe("the connections grants and policies (SQL migration)", () => {
  const sql = flat(policySql);

  it("starts from nothing and gives the runtime role exactly SELECT, INSERT, DELETE and two updatable columns", () => {
    // Whole statements, up to the semicolon: "TO rls_client, authenticated" fails.
    expect(sql).toContain(
      "REVOKE ALL ON TABLE public.connections FROM PUBLIC, anon, authenticated, rls_client;",
    );
    expect(sql).toContain(
      "GRANT SELECT, INSERT, DELETE ON TABLE public.connections TO rls_client;",
    );
    expect(sql).toContain(
      "GRANT UPDATE (status, responded_at) ON public.connections TO rls_client;",
    );
    // Nothing else is granted on the table, and to nobody else.
    const tableGrants = [
      ...sql.matchAll(
        /GRANT [^;]*? ON (?:TABLE )?public\.connections TO ([^;]+);/g,
      ),
    ];
    expect(tableGrants.map((match) => match[1])).toEqual([
      "rls_client",
      "rls_client",
    ]);
  });

  it("lets a party see only the rows it is part of", () => {
    expect(sql).toContain(
      "CREATE POLICY connections_select_party ON public.connections FOR SELECT TO authenticated USING ( requester_id = private.current_account_id() OR addressee_id = private.current_account_id() )",
    );
  });

  it("lets the requester insert only a PENDING row, from itself, with no response time", () => {
    expect(sql).toContain(
      "CREATE POLICY connections_insert_requester ON public.connections FOR INSERT TO authenticated WITH CHECK ( requester_id = private.current_account_id() AND status = 'PENDING' AND responded_at IS NULL )",
    );
  });

  it("lets ONLY the addressee move a PENDING row to ACCEPTED", () => {
    expect(sql).toContain(
      "CREATE POLICY connections_update_addressee_accepts ON public.connections FOR UPDATE TO authenticated USING ( addressee_id = private.current_account_id() AND status = 'PENDING' ) WITH CHECK ( addressee_id = private.current_account_id() AND status = 'ACCEPTED' )",
    );
  });

  it("lets either party delete a row", () => {
    expect(sql).toContain(
      "CREATE POLICY connections_delete_party ON public.connections FOR DELETE TO authenticated USING ( requester_id = private.current_account_id() OR addressee_id = private.current_account_id() )",
    );
  });

  it("creates exactly those four policies, all on connections", () => {
    const policies = [...sql.matchAll(/CREATE POLICY (\w+) ON ([\w.]+)/g)];

    expect(policies.map((match) => match[1])).toEqual([
      "connections_select_party",
      "connections_insert_requester",
      "connections_update_addressee_accepts",
      "connections_delete_party",
    ]);
    expect(new Set(policies.map((match) => match[2]))).toEqual(
      new Set(["public.connections"]),
    );
  });

  it("changes no other table's access: no other policy, no other grant, no other table touched", () => {
    expect(sql).not.toMatch(/ALTER POLICY|DROP POLICY|DROP TABLE|ALTER TABLE/);
    for (const forbidden of [
      "traveler_profiles",
      "traveler_health",
      "traveler_dietary",
      "traveler_medications",
      "travel_documents",
      "family_links",
      "trip_participants",
    ]) {
      // Read inside the functions only, never granted, never a policy target.
      expect(sql).not.toMatch(
        new RegExp(`(?:GRANT|REVOKE|POLICY)[^;]*\\b${forbidden}\\b`),
      );
    }
    const grantsAndRevokes = [...sql.matchAll(/(?:GRANT|REVOKE) [^;]*;?/g)].map(
      (match) => match[0],
    );
    for (const statement of grantsAndRevokes) {
      expect(statement, statement).toMatch(
        /connections|private\.(?:connection_target_by_handle|my_connections)/,
      );
    }
  });
});

describe("private.connection_target_by_handle (the migration text)", () => {
  const body = (): string => functionBody("connection_target_by_handle");

  it("compares the handle with plain equality and reuses the exact lookup's own rule", () => {
    expect(body()).toMatch(/profile\.handle\s*=\s*target_handle/);
    expect(body()).toMatch(
      /EXISTS\s*\(\s*SELECT 1 FROM private\.find_person_by_handle\(target_handle\)\s*\)/,
    );
    expect(body()).not.toMatch(
      /\b(?:i?like|similar|regexp_\w+|position|strpos|starts_with|levenshtein|similarity|soundex|metaphone)\b|~|%|\blower\s*\(/i,
    );
    expect(body()).not.toMatch(/\bLIMIT\b|\bOFFSET\b/i);
  });

  it("answers a signed-in caller only and returns just an account id", () => {
    expect(body()).toMatch(/private\.current_account_id\(\)\s+IS NOT NULL/);
    expect(flat(policySql)).toMatch(
      /FUNCTION private\.connection_target_by_handle\( target_handle text \) RETURNS uuid/,
    );
    expect(body()).toMatch(/^\s*SELECT profile\.id\s+FROM/);
  });
});

describe("private.my_connections (the migration text)", () => {
  const body = (): string => functionBody("my_connections");

  it("returns exactly the connection, how it stands, the other person's handle and name", () => {
    const signature =
      /RETURNS TABLE \(([^)]*)\)/i.exec(code(policySql))?.[1] ?? "";

    expect(signature.replace(/\s+/g, " ").trim()).toBe(
      "connection_id uuid, status text, is_requester boolean, handle text, display_name text, created_at timestamptz",
    );
  });

  it("names no column that identifies the other account or reaches beyond handle and name", () => {
    for (const forbidden of [
      "email",
      "other.id,",
      "traveler.id",
      "owner_id",
      "avatar_url",
      "locale",
      "home_iana_zone",
      "base_currency",
      "ingestion_alias",
      "birth_date",
      "nationality",
      "residence_country",
      "notes",
      "traveler_health",
      "traveler_dietary",
      "traveler_medications",
      "travel_documents",
    ]) {
      expect(body(), forbidden).not.toContain(forbidden);
    }
    // The only traveler columns it reads are the two that make "Marie D.".
    const travelerColumns = [...body().matchAll(/traveler\.(\w+)/g)].map(
      (match) => match[1],
    );
    expect(new Set(travelerColumns)).toEqual(
      new Set(["first_name", "last_name", "account_id"]),
    );
  });

  it("shows only the caller's own connections, and the OTHER party's profile", () => {
    expect(body()).toMatch(
      /WHERE private\.current_account_id\(\) IS NOT NULL\s+AND \(\s*connection\.requester_id = private\.current_account_id\(\)\s+OR connection\.addressee_id = private\.current_account_id\(\)\s*\)/,
    );
    expect(body()).toMatch(
      /ON other\.id = CASE\s+WHEN connection\.requester_id = private\.current_account_id\(\)\s+THEN connection\.addressee_id\s+ELSE connection\.requester_id\s+END/,
    );
  });

  it("never names the full last name: the chosen name, else 'Marie D.', else the handle", () => {
    expect(body()).toMatch(
      /COALESCE\(\s*NULLIF\(btrim\(other\.display_name\), ''\)/,
    );
    expect(body()).toContain(
      "upper(left(btrim(traveler.last_name), 1)) || '.'",
    );
    expect(body()).toMatch(/,\s*other\.handle\s*\),/);
    // No pattern anywhere.
    expect(body()).not.toMatch(/\b(?:i?like|similar|regexp_\w+)\b|~|%/i);
  });

  it("leaves out a connection whose other party has no handle, so the handle is never null", () => {
    expect(body()).toMatch(/AND other\.handle IS NOT NULL/);
  });
});

describe("both functions' privileges", () => {
  const sql = flat(policySql);

  it.each([
    ["connection_target_by_handle", "text"],
    ["my_connections", ""],
  ])("%s is SECURITY DEFINER, STABLE, with an empty search_path", (name) => {
    const header = new RegExp(
      `FUNCTION private\\.${name}\\([^)]*\\) RETURNS [\\s\\S]*?LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS`,
    );

    expect(sql).toMatch(header);
  });

  it.each([
    ["connection_target_by_handle", "text"],
    ["my_connections", ""],
  ])("%s may be executed by the runtime role only", (name, args) => {
    expect(sql).toContain(
      `REVOKE ALL ON FUNCTION private.${name}(${args}) FROM PUBLIC, anon, authenticated;`,
    );
    expect(sql).toContain(
      `GRANT EXECUTE ON FUNCTION private.${name}(${args}) TO rls_client;`,
    );
    // The whole grantee list, up to the semicolon: "rls_client, authenticated" fails.
    const executeGrants = [
      ...sql.matchAll(
        new RegExp(
          `GRANT EXECUTE ON FUNCTION private\\.${name}\\([^)]*\\) TO ([^;]+);`,
          "g",
        ),
      ),
    ];
    expect(executeGrants.map((match) => match[1])).toEqual(["rls_client"]);
  });

  it("runs in one transaction", () => {
    expect(code(policySql)).toMatch(/^\s*BEGIN;[\s\S]*COMMIT;\s*$/);
  });
});
