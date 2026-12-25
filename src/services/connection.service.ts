import { Inject, Injectable } from "@nestjs/common";
import type { RequestAuth } from "../auth/types";
import {
  CONNECTION_REPOSITORY,
  PROFILE_REPOSITORY,
} from "../constants/repository-tokens.constants";
import {
  decideConnectionRequest,
  groupConnections,
  type ConnectionPerson,
  type ConnectionStatus,
  type GroupedConnections,
} from "../domain/connections";
import {
  ConflictError,
  InvalidInputError,
  NotFoundError,
  UniqueConstraintViolationError,
} from "../domain/errors";
import { checkHandle } from "../domain/handles";
import { utcNowStoredDate } from "../domain/time";
import type { IConnectionRepository } from "../repositories/interfaces/IConnectionRepository";
import type { IProfileRepository } from "../repositories/interfaces/IProfileRepository";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";

/** A connection and where it stands, as the request and accept routes answer. */
export interface ConnectionState extends ConnectionPerson {
  readonly status: ConnectionStatus;
}

/**
 * Two requests that cross each other can both find "nothing yet" and both
 * insert; the pair's unique index lets one win. The loser tries again once and
 * then finds the winner's row (and accepts it).
 */
const MAX_REQUEST_ATTEMPTS = 2;

/** The row changed under a request between reading it and acting on it. */
class ConnectionChangedError extends Error {
  constructor() {
    super("The connection changed while it was being answered");
    this.name = "ConnectionChangedError";
  }
}

@Injectable()
export class ConnectionService {
  constructor(
    @Inject(CONNECTION_REPOSITORY)
    private readonly connectionRepository: IConnectionRepository,
    @Inject(PROFILE_REPOSITORY)
    private readonly profileRepository: IProfileRepository,
    private readonly rlsUnitOfWork: RlsUnitOfWork,
  ) {}

  /**
   * Asks the person with this exact handle to connect, or ACCEPTS their request
   * when they already asked the caller (two crossing requests become one
   * connection).
   *
   * A malformed, reserved or unknown handle is the same `404 HANDLE_NOT_FOUND`
   * as the lookup's. The caller needs a handle of their own, so the other person
   * always sees who is asking. The handle is not logged.
   *
   * @throws NotFoundError HANDLE_NOT_FOUND.
   * @throws ConflictError HANDLE_REQUIRED, ALREADY_CONNECTED, REQUEST_ALREADY_SENT.
   * @throws InvalidInputError CANNOT_CONNECT_SELF.
   */
  async request(
    auth: RequestAuth,
    rawHandle: string,
  ): Promise<ConnectionState> {
    const checked = checkHandle(rawHandle);
    if (checked.kind !== "valid") throw new NotFoundError("Handle");

    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.rlsUnitOfWork.execute(auth, (transaction) =>
          this.requestOnce(transaction, auth, checked.handle),
        );
      } catch (error) {
        const raced =
          error instanceof UniqueConstraintViolationError ||
          error instanceof ConnectionChangedError;
        if (!raced) throw error;

        if (attempt >= MAX_REQUEST_ATTEMPTS) {
          throw new ConflictError(
            "A request between you two is already in progress",
            "REQUEST_ALREADY_SENT",
            "handle",
          );
        }
      }
    }
  }

  /** The caller's Cadencers, the requests waiting for them and those they sent. */
  list(auth: RequestAuth): Promise<GroupedConnections> {
    return this.rlsUnitOfWork.execute(auth, async (transaction) =>
      groupConnections(await this.connectionRepository.listMine(transaction)),
    );
  }

  /**
   * The addressee accepts a PENDING request. Anything else is the same
   * `404 CONNECTION_NOT_FOUND`: an unknown id, a request that is not addressed
   * to the caller (the requester included), and one already accepted.
   */
  accept(auth: RequestAuth, connectionId: string): Promise<ConnectionState> {
    return this.rlsUnitOfWork.execute(auth, async (transaction) => {
      const accepted = await this.connectionRepository.accept(
        transaction,
        connectionId,
        auth.accountId,
        utcNowStoredDate(),
      );
      if (!accepted) throw new NotFoundError("Connection");

      // Rolled back with the accept if the other person cannot be shown.
      return this.stateOf(transaction, connectionId, "ACCEPTED");
    });
  }

  /** The addressee declines a PENDING request: the row is deleted. */
  async decline(auth: RequestAuth, connectionId: string): Promise<void> {
    const declined = await this.rlsUnitOfWork.execute(auth, (transaction) =>
      this.connectionRepository.declineIncoming(
        transaction,
        connectionId,
        auth.accountId,
      ),
    );
    if (!declined) throw new NotFoundError("Connection");
  }

  /**
   * Cancels the caller's own pending request, or removes a Cadencer (either of
   * the two may). An incoming pending request is declined, not removed here.
   */
  async remove(auth: RequestAuth, connectionId: string): Promise<void> {
    const removed = await this.rlsUnitOfWork.execute(auth, (transaction) =>
      this.connectionRepository.remove(
        transaction,
        connectionId,
        auth.accountId,
      ),
    );
    if (!removed) throw new NotFoundError("Connection");
  }

  private async requestOnce(
    transaction: RlsTransactionClient,
    auth: RequestAuth,
    handle: string,
  ): Promise<ConnectionState> {
    const me = auth.accountId;

    // Checked first, whoever the target is, so it says nothing about them.
    const own = await this.profileRepository.findById(transaction, me);
    if (own === null || own.handle === null) {
      throw new ConflictError(
        "Set your own handle before asking someone to connect",
        "HANDLE_REQUIRED",
      );
    }

    const target = await this.connectionRepository.findTargetAccountId(
      transaction,
      handle,
    );
    if (target === null) throw new NotFoundError("Handle");

    const existing =
      target === me
        ? null
        : await this.connectionRepository.findBetween(transaction, me, target);
    const decision = decideConnectionRequest({ existing, me, target });

    switch (decision.kind) {
      case "self":
        throw new InvalidInputError(
          "This handle is yours: a connection needs two different people",
          "CANNOT_CONNECT_SELF",
          "handle",
        );
      case "already_connected":
        throw new ConflictError(
          "You and this person are already Cadencers",
          "ALREADY_CONNECTED",
          "handle",
        );
      case "already_sent":
        throw new ConflictError(
          "You already asked this person to connect",
          "REQUEST_ALREADY_SENT",
          "handle",
        );
      case "accept": {
        const accepted = await this.connectionRepository.accept(
          transaction,
          decision.connectionId,
          me,
          utcNowStoredDate(),
        );
        if (!accepted) throw new ConnectionChangedError();

        return this.stateOf(transaction, decision.connectionId, "ACCEPTED");
      }
      case "create": {
        const connectionId = await this.connectionRepository.create(
          transaction,
          me,
          target,
        );

        return this.stateOf(transaction, connectionId, "PENDING");
      }
    }
  }

  private async stateOf(
    transaction: RlsTransactionClient,
    connectionId: string,
    status: ConnectionStatus,
  ): Promise<ConnectionState> {
    const rows = await this.connectionRepository.listMine(transaction);
    const row = rows.find(
      (candidate) => candidate.connectionId === connectionId,
    );
    if (row === undefined) throw new NotFoundError("Connection");

    return {
      connectionId: row.connectionId,
      displayName: row.displayName,
      handle: row.handle,
      status,
    };
  }
}
