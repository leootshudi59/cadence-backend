import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import { NotFoundError } from "../domain/errors";
import type {
  IPersonRepository,
  PersonByHandle,
} from "../repositories/interfaces/IPersonRepository";
import type { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import { PeopleService } from "./people.service";

const auth = {} as RequestAuth;
const marie: PersonByHandle = {
  displayName: "Marie D.",
  handle: "marie_d",
  isSelf: false,
};

function setup(found: PersonByHandle | null) {
  const repository = {
    findByHandle: vi
      .fn<IPersonRepository["findByHandle"]>()
      .mockResolvedValue(found),
  };
  const unitOfWork = {
    execute: <T>(
      _auth: RequestAuth,
      op: (tx: RlsTransactionClient) => Promise<T>,
    ) => op({} as RlsTransactionClient),
  };

  return {
    repository,
    service: new PeopleService(
      repository,
      unitOfWork as unknown as RlsUnitOfWork,
    ),
  };
}

describe("PeopleService.findByHandle", () => {
  it("looks up the NORMALIZED handle, as typed ('@Marie_D ' is 'marie_d')", async () => {
    const { repository, service } = setup(marie);

    await expect(service.findByHandle(auth, "@Marie_D ")).resolves.toEqual(
      marie,
    );
    expect(repository.findByHandle).toHaveBeenCalledWith({}, "marie_d");
  });

  it("passes the handle through unchanged: no wildcard, no prefix, no suffix", async () => {
    const { repository, service } = setup(marie);

    await service.findByHandle(auth, "marie_d");

    expect(repository.findByHandle.mock.calls).toEqual([[{}, "marie_d"]]);
  });

  it("answers HANDLE_NOT_FOUND when nobody holds it", async () => {
    const { service } = setup(null);

    const failure = await service
      .findByHandle(auth, "nobody_here")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(NotFoundError);
    expect(failure).toMatchObject({ code: "HANDLE_NOT_FOUND" });
  });

  it.each([
    ["too short", "ab"],
    ["too long", "a".repeat(21)],
    ["a wildcard", "marie%"],
    ["a pattern character", "marie*"],
    ["a space inside", "ma rie"],
    ["empty", ""],
    ["reserved", "admin"],
    ["reserved, upper case", "@Admin"],
  ])(
    "answers the SAME 404 for a handle that is %s, without reading the database",
    async (_why, raw) => {
      const { repository, service } = setup(marie);

      const failure = await service
        .findByHandle(auth, raw)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(NotFoundError);
      expect(failure).toMatchObject({
        code: "HANDLE_NOT_FOUND",
        message: "Handle not found",
      });
      expect(repository.findByHandle).not.toHaveBeenCalled();
    },
  );
});
