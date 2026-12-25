import { describe, expect, it, vi } from "vitest";
import { dateOnlyToStoredDate, utcNowStoredDate } from "../../domain/time";
import type { RlsTransactionClient } from "../types";
import { PrismaConnectionRepository } from "./prisma-connection.repository";

const ME = "10000000-0000-4000-8000-00000000000a";
const THEM = "10000000-0000-4000-8000-00000000000b";
const ROW = "30000000-0000-4000-8000-000000000001";

function setup(raw: unknown[] = []) {
  const queryRaw = vi.fn<
    (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>
  >(() => Promise.resolve(raw));
  const connection = {
    create: vi.fn().mockResolvedValue({ id: ROW }),
    deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    findFirst: vi.fn().mockResolvedValue(null),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  };

  return {
    connection,
    queryRaw,
    repository: new PrismaConnectionRepository(),
    transaction: {
      $queryRaw: queryRaw,
      connection,
    } as unknown as RlsTransactionClient,
  };
}

describe("PrismaConnectionRepository.findTargetAccountId", () => {
  it("calls the narrow function with the handle as ONE bound value and no pattern", async () => {
    const { queryRaw, repository, transaction } = setup([{ account_id: THEM }]);

    await expect(
      repository.findTargetAccountId(transaction, "bea_two"),
    ).resolves.toBe(THEM);

    const [strings, ...values] = queryRaw.mock.calls[0] ?? [];
    expect(values).toEqual(["bea_two"]);
    const sql = (strings ?? []).join("?");
    expect(sql).toContain("private.connection_target_by_handle(");
    expect(sql).not.toMatch(/\b(?:i?like|similar|regexp)\b|~|%/i);
    expect(sql).not.toMatch(/public\.profiles|\bFROM\s+profiles\b/i);
  });

  it("is null when the function finds nobody", async () => {
    const none = setup([{ account_id: null }]);
    const empty = setup([]);

    await expect(
      none.repository.findTargetAccountId(none.transaction, "x_y_z"),
    ).resolves.toBeNull();
    await expect(
      empty.repository.findTargetAccountId(empty.transaction, "x_y_z"),
    ).resolves.toBeNull();
  });
});

describe("PrismaConnectionRepository.findBetween", () => {
  it("looks for the pair in both directions", async () => {
    const { connection, repository, transaction } = setup();

    await repository.findBetween(transaction, ME, THEM);

    expect(connection.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { addresseeId: THEM, requesterId: ME },
          { addresseeId: ME, requesterId: THEM },
        ],
      },
    });
  });

  it("returns ids and status only", async () => {
    const { connection, repository, transaction } = setup();
    connection.findFirst.mockResolvedValue({
      addresseeId: THEM,
      createdAt: utcNowStoredDate(),
      id: ROW,
      requesterId: ME,
      respondedAt: null,
      status: "PENDING",
    });

    await expect(
      repository.findBetween(transaction, ME, THEM),
    ).resolves.toEqual({
      addresseeId: THEM,
      id: ROW,
      requesterId: ME,
      status: "PENDING",
    });
  });
});

describe("PrismaConnectionRepository writes", () => {
  it("creates a PENDING row from the requester", async () => {
    const { connection, repository, transaction } = setup();

    await expect(repository.create(transaction, ME, THEM)).resolves.toBe(ROW);
    expect(connection.create).toHaveBeenCalledWith({
      data: { addresseeId: THEM, requesterId: ME, status: "PENDING" },
      select: { id: true },
    });
  });

  it("accepts only a PENDING row addressed to the caller, setting status and response time", async () => {
    const { connection, repository, transaction } = setup();
    const at = dateOnlyToStoredDate("2026-12-25");

    await expect(repository.accept(transaction, ROW, THEM, at)).resolves.toBe(
      true,
    );
    expect(connection.updateMany).toHaveBeenCalledWith({
      data: { respondedAt: at, status: "ACCEPTED" },
      where: { addresseeId: THEM, id: ROW, status: "PENDING" },
    });
  });

  it("is false when nothing was accepted", async () => {
    const { connection, repository, transaction } = setup();
    connection.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      repository.accept(transaction, ROW, THEM, utcNowStoredDate()),
    ).resolves.toBe(false);
  });

  it("declines only a PENDING row addressed to the caller", async () => {
    const { connection, repository, transaction } = setup();

    await repository.declineIncoming(transaction, ROW, THEM);

    expect(connection.deleteMany).toHaveBeenCalledWith({
      where: { addresseeId: THEM, id: ROW, status: "PENDING" },
    });
  });

  it("removes only the caller's own PENDING request or an ACCEPTED row the caller is part of", async () => {
    const { connection, repository, transaction } = setup();

    await repository.remove(transaction, ROW, ME);

    expect(connection.deleteMany).toHaveBeenCalledWith({
      where: {
        id: ROW,
        OR: [
          { requesterId: ME, status: "PENDING" },
          {
            OR: [{ requesterId: ME }, { addresseeId: ME }],
            status: "ACCEPTED",
          },
        ],
      },
    });
  });

  it("is false when nothing was deleted", async () => {
    const { connection, repository, transaction } = setup();
    connection.deleteMany.mockResolvedValue({ count: 0 });

    await expect(repository.remove(transaction, ROW, ME)).resolves.toBe(false);
    await expect(
      repository.declineIncoming(transaction, ROW, ME),
    ).resolves.toBe(false);
  });
});

describe("PrismaConnectionRepository.listMine", () => {
  it("reads only the narrow function, never a table, and maps its columns", async () => {
    const { queryRaw, repository, transaction } = setup([
      {
        connection_id: ROW,
        created_at: utcNowStoredDate(),
        display_name: "Bea T.",
        email: "leak@example.test",
        handle: "bea_two",
        is_requester: false,
        status: "PENDING",
      },
    ]);

    const rows = await repository.listMine(transaction);

    expect(rows).toEqual([
      {
        connectionId: ROW,
        displayName: "Bea T.",
        handle: "bea_two",
        isRequester: false,
        status: "PENDING",
      },
    ]);
    const [strings] = queryRaw.mock.calls[0] ?? [];
    const sql = (strings ?? []).join("?");
    expect(sql).toContain("private.my_connections()");
    expect(sql).not.toMatch(/public\.|\bFROM\s+(?:profiles|connections)\b/i);
    expect(sql).toMatch(/ORDER BY created_at DESC, connection_id/);
  });

  it("refuses a status it does not know rather than guessing", async () => {
    const { repository, transaction } = setup([
      {
        connection_id: ROW,
        display_name: "Bea",
        handle: "bea_two",
        is_requester: true,
        status: "BLOCKED",
      },
    ]);

    await expect(repository.listMine(transaction)).rejects.toThrow(
      "Unknown connection status",
    );
  });
});
