import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import { ConflictError } from "../domain/errors";
import type { TripParticipant } from "../generated/prisma/client";
import type { IParticipantRepository } from "../repositories/interfaces/IParticipantRepository";
import type { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import { ParticipantService } from "./participant.service";

const auth = {} as RequestAuth;
const TRIP_ID = "30000000-0000-4000-8000-000000000001";
const TRAVELER_ID = "20000000-0000-4000-8000-000000000001";

const owner = {
  id: "50000000-0000-4000-8000-000000000001",
  tripId: TRIP_ID,
  travelerId: TRAVELER_ID,
  role: "OWNER",
  inviteStatus: "ACCEPTED",
  canViewDocuments: false,
} as TripParticipant;

function setup(existing: TripParticipant | null) {
  const repository = {
    create: vi.fn<IParticipantRepository["create"]>().mockResolvedValue(owner),
    delete: vi.fn<IParticipantRepository["delete"]>(),
    findAll: vi.fn<IParticipantRepository["findAll"]>(),
    findById: vi.fn<IParticipantRepository["findById"]>(),
    findByTraveler: vi
      .fn<IParticipantRepository["findByTraveler"]>()
      .mockResolvedValue(existing),
    update: vi.fn<IParticipantRepository["update"]>(),
  };
  const unitOfWork = {
    execute: <T>(
      _auth: RequestAuth,
      op: (tx: RlsTransactionClient) => Promise<T>,
    ) => op({} as RlsTransactionClient),
  };

  return {
    repository,
    service: new ParticipantService(
      repository,
      unitOfWork as unknown as RlsUnitOfWork,
    ),
  };
}

const request = {
  travelerId: TRAVELER_ID,
  role: "owner",
  inviteStatus: "accepted",
  canViewDocuments: false,
} as const;

describe("ParticipantService.create", () => {
  it("creates a participant that does not exist yet", async () => {
    const { repository, service } = setup(null);

    await expect(service.create(auth, TRIP_ID, request)).resolves.toBe(owner);
    expect(repository.create).toHaveBeenCalledTimes(1);
  });

  it("returns the existing participant when the request matches it exactly, so a client that still adds the owner keeps working", async () => {
    const { repository, service } = setup(owner);

    await expect(service.create(auth, TRIP_ID, request)).resolves.toBe(owner);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it.each([
    ["role", { ...request, role: "viewer" }],
    ["invitation status", { ...request, inviteStatus: "pending" }],
    ["document flag", { ...request, canViewDocuments: true }],
  ] as const)(
    "still conflicts when the %s differs",
    async (_what, different) => {
      const { repository, service } = setup(owner);

      await expect(
        service.create(auth, TRIP_ID, different),
      ).rejects.toBeInstanceOf(ConflictError);
      expect(repository.create).not.toHaveBeenCalled();
    },
  );
});
