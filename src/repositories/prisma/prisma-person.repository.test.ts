import { describe, expect, it, vi } from "vitest";
import type { RlsTransactionClient } from "../types";
import { PrismaPersonRepository } from "./prisma-person.repository";

/** A transaction whose tagged-template `$queryRaw` records exactly what it was given. */
function transactionReturning(rows: unknown[]) {
  const queryRaw = vi.fn<
    (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>
  >(() => Promise.resolve(rows));

  return {
    queryRaw,
    transaction: { $queryRaw: queryRaw } as unknown as RlsTransactionClient,
  };
}

describe("PrismaPersonRepository.findByHandle", () => {
  it("calls the narrow database function with the handle as ONE bound value, exactly as given", async () => {
    const { queryRaw, transaction } = transactionReturning([]);

    await new PrismaPersonRepository().findByHandle(transaction, "marie_d");

    expect(queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = queryRaw.mock.calls[0] ?? [];
    // The handle is a parameter (never glued into the SQL), with no `%`, no
    // `_` and nothing appended: the function compares it with `=`.
    expect(values).toEqual(["marie_d"]);
    const sql = (strings ?? []).join("?");
    expect(sql).toContain("private.find_person_by_handle(");
    expect(sql).not.toMatch(/\b(?:i?like|similar|regexp)\b|~|%/i);
    // It never reads the profiles table itself.
    expect(sql).not.toMatch(/public\.profiles|\bFROM\s+profiles\b/i);
  });

  it("returns the three columns it was given, renamed, and nothing else", async () => {
    const { transaction } = transactionReturning([
      {
        display_name: "Marie D.",
        handle: "marie_d",
        is_self: true,
        id: "not-for-strangers",
        email: "marie@example.test",
      },
    ]);

    const person = await new PrismaPersonRepository().findByHandle(
      transaction,
      "marie_d",
    );

    expect(person).toEqual({
      displayName: "Marie D.",
      handle: "marie_d",
      isSelf: true,
    });
  });

  it("is null when the function returns no row", async () => {
    const { transaction } = transactionReturning([]);

    await expect(
      new PrismaPersonRepository().findByHandle(transaction, "nobody"),
    ).resolves.toBeNull();
  });
});
