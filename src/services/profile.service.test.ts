import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import {
  ConflictError,
  InvalidRequestError,
  NotFoundError,
  TravelerRequiredError,
  UniqueConstraintViolationError,
} from "../domain/errors";
import type { Profile } from "../generated/prisma/client";
import type { IProfileRepository } from "../repositories/interfaces/IProfileRepository";
import type { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import { ProfileService } from "./profile.service";

const ACCOUNT_ID = "10000000-0000-4000-8000-000000000001";
const TRAVELER_ID = "20000000-0000-4000-8000-000000000001";

const withTraveler = {
  accountId: ACCOUNT_ID,
  travelerProfileId: TRAVELER_ID,
} as RequestAuth;
const withoutTraveler = {
  accountId: ACCOUNT_ID,
  travelerProfileId: null,
} as RequestAuth;

function profileWith(handle: string): Profile {
  return { id: ACCOUNT_ID, handle } as Profile;
}

function setup(outcome: "ok" | "taken" | "no-profile" | "failure" = "ok") {
  const repository = {
    findById: vi.fn<IProfileRepository["findById"]>(),
    put: vi.fn<IProfileRepository["put"]>(),
    setHandle: vi.fn<IProfileRepository["setHandle"]>((_tx, _id, handle) => {
      if (outcome === "taken") {
        return Promise.reject(new UniqueConstraintViolationError());
      }
      if (outcome === "failure") return Promise.reject(new Error("boom"));
      return Promise.resolve(
        outcome === "no-profile" ? null : profileWith(handle),
      );
    }),
  };
  const unitOfWork = {
    execute: <T>(
      _auth: RequestAuth,
      op: (tx: RlsTransactionClient) => Promise<T>,
    ) => op({} as RlsTransactionClient),
  };

  return {
    repository,
    service: new ProfileService(
      repository,
      unitOfWork as unknown as RlsUnitOfWork,
    ),
  };
}

describe("ProfileService.setHandle", () => {
  it("normalizes before it writes: '@Leo ' is 'leo'", async () => {
    const { repository, service } = setup();

    const profile = await service.setHandle(withTraveler, "@Leo ");

    expect(profile.handle).toBe("leo");
    expect(repository.setHandle).toHaveBeenCalledTimes(1);
    expect(repository.setHandle).toHaveBeenCalledWith({}, ACCOUNT_ID, "leo");
  });

  it("writes to the caller's own account, taken from the verified identity", async () => {
    const { repository, service } = setup();

    await service.setHandle(withTraveler, "leo");

    expect(repository.setHandle.mock.calls[0]?.[1]).toBe(ACCOUNT_ID);
  });

  it.each(["", "ab", "a".repeat(21), "le-o", "@@leo", "Léo"])(
    "refuses %j as HANDLE_INVALID on the field `handle`, writing nothing",
    async (raw) => {
      const { repository, service } = setup();

      const failure = await service
        .setHandle(withTraveler, raw)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(InvalidRequestError);
      expect(failure).toMatchObject({
        code: "HANDLE_INVALID",
        field: "handle",
      });
      expect(repository.setHandle).not.toHaveBeenCalled();
    },
  );

  it.each(["admin", "Admin", "@SUPPORT", "null"])(
    "refuses %s as HANDLE_RESERVED, writing nothing",
    async (raw) => {
      const { repository, service } = setup();

      const failure = await service
        .setHandle(withTraveler, raw)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(InvalidRequestError);
      expect(failure).toMatchObject({
        code: "HANDLE_RESERVED",
        field: "handle",
      });
      expect(repository.setHandle).not.toHaveBeenCalled();
    },
  );

  it("needs a traveler of its own: TRAVELER_REQUIRED, nothing written", async () => {
    const { repository, service } = setup();

    const failure = await service
      .setHandle(withoutTraveler, "leo")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(TravelerRequiredError);
    expect(failure).toMatchObject({ code: "TRAVELER_REQUIRED" });
    expect(repository.setHandle).not.toHaveBeenCalled();
  });

  it("judges the text before the traveler: a bad handle is 400 even without one", async () => {
    const { service } = setup();

    await expect(service.setHandle(withoutTraveler, "x")).rejects.toMatchObject(
      { code: "HANDLE_INVALID" },
    );
  });

  it("answers HANDLE_TAKEN when another account holds the handle", async () => {
    const { service } = setup("taken");

    const failure = await service
      .setHandle(withTraveler, "leo")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictError);
    expect(failure).toMatchObject({ code: "HANDLE_TAKEN", field: "handle" });
  });

  it("answers PROFILE_NOT_FOUND when the account has no profile", async () => {
    const { service } = setup("no-profile");

    const failure = await service
      .setHandle(withTraveler, "leo")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(NotFoundError);
    expect(failure).toMatchObject({ code: "PROFILE_NOT_FOUND" });
  });

  it("does not turn an unexpected failure into HANDLE_TAKEN", async () => {
    const { service } = setup("failure");

    await expect(service.setHandle(withTraveler, "leo")).rejects.toThrow(
      "boom",
    );
  });
});
