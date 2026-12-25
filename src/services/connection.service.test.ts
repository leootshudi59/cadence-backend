import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import type { ConnectionListRow } from "../domain/connections";
import {
  ConflictError,
  InvalidInputError,
  NotFoundError,
  UniqueConstraintViolationError,
} from "../domain/errors";
import type { Profile } from "../generated/prisma/client";
import type { IConnectionRepository } from "../repositories/interfaces/IConnectionRepository";
import type { IProfileRepository } from "../repositories/interfaces/IProfileRepository";
import type { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import { ConnectionService } from "./connection.service";

const ME = "10000000-0000-4000-8000-00000000000a";
const THEM = "10000000-0000-4000-8000-00000000000b";
const ROW = "30000000-0000-4000-8000-000000000001";
const auth = { accountId: ME } as RequestAuth;

/** What an accept was called with, and whether its response time is a real timestamp. */
function acceptCall(accept: { mock: { calls: unknown[][] } }) {
  const call = accept.mock.calls[0] ?? [];

  return {
    connection: call[1],
    isTimestamp: Object.prototype.toString.call(call[3]) === "[object Date]",
    who: call[2],
  };
}

const bea: ConnectionListRow = {
  connectionId: ROW,
  displayName: "Bea T.",
  handle: "bea_two",
  isRequester: true,
  status: "PENDING",
};

function setup(
  options: {
    handle?: string | null;
    profile?: boolean;
    target?: string | null;
  } = {},
) {
  const hasProfile = options.profile ?? true;
  const connections = {
    accept: vi.fn<IConnectionRepository["accept"]>().mockResolvedValue(true),
    create: vi.fn<IConnectionRepository["create"]>().mockResolvedValue(ROW),
    declineIncoming: vi
      .fn<IConnectionRepository["declineIncoming"]>()
      .mockResolvedValue(true),
    findBetween: vi
      .fn<IConnectionRepository["findBetween"]>()
      .mockResolvedValue(null),
    findTargetAccountId: vi
      .fn<IConnectionRepository["findTargetAccountId"]>()
      .mockResolvedValue(options.target === undefined ? THEM : options.target),
    listMine: vi
      .fn<IConnectionRepository["listMine"]>()
      .mockResolvedValue([bea]),
    remove: vi.fn<IConnectionRepository["remove"]>().mockResolvedValue(true),
  };
  const profiles = {
    findById: vi.fn<IProfileRepository["findById"]>().mockResolvedValue(
      hasProfile
        ? ({
            handle: options.handle === undefined ? "ada_one" : options.handle,
          } as Profile)
        : null,
    ),
    put: vi.fn<IProfileRepository["put"]>(),
    setHandle: vi.fn<IProfileRepository["setHandle"]>(),
  };
  const executions = vi.fn();
  const unitOfWork = {
    execute: <T>(
      who: RequestAuth,
      op: (tx: RlsTransactionClient) => Promise<T>,
    ) => {
      executions(who);

      return op({} as RlsTransactionClient);
    },
  };

  return {
    connections,
    executions,
    profiles,
    service: new ConnectionService(
      connections,
      profiles,
      unitOfWork as unknown as RlsUnitOfWork,
    ),
  };
}

describe("ConnectionService.request", () => {
  it("looks up the NORMALIZED handle and creates a PENDING request from the caller", async () => {
    const { connections, service } = setup();

    await expect(service.request(auth, " @Bea_Two ")).resolves.toEqual({
      connectionId: ROW,
      displayName: "Bea T.",
      handle: "bea_two",
      status: "PENDING",
    });
    expect(connections.findTargetAccountId).toHaveBeenCalledWith({}, "bea_two");
    expect(connections.create).toHaveBeenCalledWith({}, ME, THEM);
  });

  it.each(["no spaces allowed", "admin", "ab", ""])(
    "answers the handle %j with HANDLE_NOT_FOUND without touching the database",
    async (handle) => {
      const { connections, executions, service } = setup();

      await expect(service.request(auth, handle)).rejects.toMatchObject({
        code: "HANDLE_NOT_FOUND",
      });
      expect(executions).not.toHaveBeenCalled();
      expect(connections.findTargetAccountId).not.toHaveBeenCalled();
    },
  );

  it("answers an unknown handle with HANDLE_NOT_FOUND and creates nothing", async () => {
    const { connections, service } = setup({ target: null });

    await expect(service.request(auth, "bea_two")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(connections.create).not.toHaveBeenCalled();
  });

  it.each([
    ["no profile", { profile: false }],
    ["a profile without a handle", { handle: null }],
  ])(
    "needs the caller's own handle (%s): HANDLE_REQUIRED, before looking the target up",
    async (_why, options) => {
      const { connections, service } = setup(options);

      await expect(service.request(auth, "bea_two")).rejects.toMatchObject({
        code: "HANDLE_REQUIRED",
      });
      expect(connections.findTargetAccountId).not.toHaveBeenCalled();
      expect(connections.create).not.toHaveBeenCalled();
    },
  );

  it("refuses the caller's own handle with CANNOT_CONNECT_SELF on the handle field", async () => {
    const { connections, service } = setup({ target: ME });

    await expect(service.request(auth, "ada_one")).rejects.toMatchObject({
      code: "CANNOT_CONNECT_SELF",
      field: "handle",
    });
    await expect(service.request(auth, "ada_one")).rejects.toBeInstanceOf(
      InvalidInputError,
    );
    expect(connections.findBetween).not.toHaveBeenCalled();
    expect(connections.create).not.toHaveBeenCalled();
  });

  it("accepts the other person's pending request instead of creating one", async () => {
    const { connections, service } = setup();
    connections.findBetween.mockResolvedValue({
      addresseeId: ME,
      id: ROW,
      requesterId: THEM,
      status: "PENDING",
    });

    await expect(service.request(auth, "bea_two")).resolves.toMatchObject({
      status: "ACCEPTED",
    });
    expect(acceptCall(connections.accept)).toEqual({
      connection: ROW,
      isTimestamp: true,
      who: ME,
    });
    expect(connections.create).not.toHaveBeenCalled();
  });

  it.each([
    [
      "REQUEST_ALREADY_SENT",
      { addresseeId: THEM, requesterId: ME, status: "PENDING" as const },
    ],
    [
      "ALREADY_CONNECTED",
      { addresseeId: THEM, requesterId: ME, status: "ACCEPTED" as const },
    ],
  ])("answers %s without writing", async (code, existing) => {
    const { connections, service } = setup();
    connections.findBetween.mockResolvedValue({ ...existing, id: ROW });

    const failure: unknown = await service
      .request(auth, "bea_two")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictError);
    expect(failure).toMatchObject({ code, field: "handle" });
    expect(connections.create).not.toHaveBeenCalled();
    expect(connections.accept).not.toHaveBeenCalled();
  });

  it("retries ONCE in a new transaction when the insert loses a race, then accepts", async () => {
    const { connections, executions, service } = setup();
    connections.create.mockRejectedValueOnce(
      new UniqueConstraintViolationError(),
    );
    connections.findBetween.mockResolvedValueOnce(null).mockResolvedValueOnce({
      addresseeId: ME,
      id: ROW,
      requesterId: THEM,
      status: "PENDING",
    });

    await expect(service.request(auth, "bea_two")).resolves.toMatchObject({
      status: "ACCEPTED",
    });
    expect(executions).toHaveBeenCalledTimes(2);
  });

  it("retries when the pending row vanished between reading and accepting it", async () => {
    const { connections, executions, service } = setup();
    connections.findBetween
      .mockResolvedValueOnce({
        addresseeId: ME,
        id: ROW,
        requesterId: THEM,
        status: "PENDING",
      })
      .mockResolvedValueOnce(null);
    connections.accept.mockResolvedValueOnce(false);

    await expect(service.request(auth, "bea_two")).resolves.toMatchObject({
      status: "PENDING",
    });
    expect(executions).toHaveBeenCalledTimes(2);
  });

  it("stops after two attempts with REQUEST_ALREADY_SENT", async () => {
    const { connections, executions, service } = setup();
    connections.create.mockRejectedValue(new UniqueConstraintViolationError());

    await expect(service.request(auth, "bea_two")).rejects.toMatchObject({
      code: "REQUEST_ALREADY_SENT",
    });
    expect(executions).toHaveBeenCalledTimes(2);
  });

  it("does not retry any other failure", async () => {
    const { connections, executions, service } = setup();
    connections.create.mockRejectedValue(new Error("db exploded"));

    await expect(service.request(auth, "bea_two")).rejects.toThrow(
      "db exploded",
    );
    expect(executions).toHaveBeenCalledTimes(1);
  });

  it("runs as the signed-in account, never an id from the request", async () => {
    const { executions, service } = setup();

    await service.request(auth, "bea_two");

    expect(executions).toHaveBeenCalledWith(auth);
  });
});

describe("ConnectionService.list", () => {
  it("groups the caller's rows", async () => {
    const { connections, service } = setup();
    connections.listMine.mockResolvedValue([
      bea,
      { ...bea, connectionId: "2", isRequester: false },
      { ...bea, connectionId: "3", status: "ACCEPTED" },
    ]);

    const grouped = await service.list(auth);

    expect(grouped.outgoing.map((p) => p.connectionId)).toEqual([ROW]);
    expect(grouped.incoming.map((p) => p.connectionId)).toEqual(["2"]);
    expect(grouped.cadencers.map((p) => p.connectionId)).toEqual(["3"]);
  });
});

describe("ConnectionService.accept", () => {
  it("accepts as the caller (the addressee) and answers the other person", async () => {
    const { connections, service } = setup();

    await expect(service.accept(auth, ROW)).resolves.toEqual({
      connectionId: ROW,
      displayName: "Bea T.",
      handle: "bea_two",
      status: "ACCEPTED",
    });
    expect(acceptCall(connections.accept)).toEqual({
      connection: ROW,
      isTimestamp: true,
      who: ME,
    });
  });

  it("answers CONNECTION_NOT_FOUND when there is nothing to accept for the caller", async () => {
    const { connections, service } = setup();
    connections.accept.mockResolvedValue(false);

    await expect(service.accept(auth, ROW)).rejects.toMatchObject({
      code: "CONNECTION_NOT_FOUND",
    });
    expect(connections.listMine).not.toHaveBeenCalled();
  });

  it("fails (so the transaction rolls back) when the other person cannot be shown", async () => {
    const { connections, service } = setup();
    connections.listMine.mockResolvedValue([]);

    await expect(service.accept(auth, ROW)).rejects.toMatchObject({
      code: "CONNECTION_NOT_FOUND",
    });
  });
});

describe("ConnectionService.decline and remove", () => {
  it("declines as the caller (the addressee)", async () => {
    const { connections, service } = setup();

    await expect(service.decline(auth, ROW)).resolves.toBeUndefined();
    expect(connections.declineIncoming).toHaveBeenCalledWith({}, ROW, ME);
  });

  it("answers CONNECTION_NOT_FOUND when there is nothing to decline", async () => {
    const { connections, service } = setup();
    connections.declineIncoming.mockResolvedValue(false);

    await expect(service.decline(auth, ROW)).rejects.toMatchObject({
      code: "CONNECTION_NOT_FOUND",
    });
  });

  it("removes as the caller", async () => {
    const { connections, service } = setup();

    await expect(service.remove(auth, ROW)).resolves.toBeUndefined();
    expect(connections.remove).toHaveBeenCalledWith({}, ROW, ME);
  });

  it("answers CONNECTION_NOT_FOUND when there is nothing to remove", async () => {
    const { connections, service } = setup();
    connections.remove.mockResolvedValue(false);

    await expect(service.remove(auth, ROW)).rejects.toMatchObject({
      code: "CONNECTION_NOT_FOUND",
    });
  });
});
