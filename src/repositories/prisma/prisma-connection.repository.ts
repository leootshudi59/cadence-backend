import { Injectable } from "@nestjs/common";
import type {
  ConnectionListRow,
  ConnectionPair,
  ConnectionStatus,
} from "../../domain/connections";
import type { IConnectionRepository } from "../interfaces/IConnectionRepository";
import type { RlsTransactionClient } from "../types";
import { rethrowPersistenceError } from "./prisma-errors";

interface ListRowFromDatabase {
  connection_id: string;
  display_name: string;
  handle: string;
  is_requester: boolean;
  status: string;
}

function asStatus(value: string): ConnectionStatus {
  if (value === "PENDING" || value === "ACCEPTED") return value;

  throw new Error("Unknown connection status");
}

@Injectable()
export class PrismaConnectionRepository implements IConnectionRepository {
  async findTargetAccountId(
    transaction: RlsTransactionClient,
    handle: string,
  ): Promise<string | null> {
    // private.connection_target_by_handle (SECURITY DEFINER) is the only way to
    // reach another account: exact equality, and only a handle the lookup finds.
    const rows = await transaction.$queryRaw<{ account_id: string | null }[]>`
      SELECT private.connection_target_by_handle(${handle}) AS account_id`;

    return rows[0]?.account_id ?? null;
  }

  async findBetween(
    transaction: RlsTransactionClient,
    accountId: string,
    otherAccountId: string,
  ): Promise<ConnectionPair | null> {
    const row = await transaction.connection.findFirst({
      where: {
        OR: [
          { requesterId: accountId, addresseeId: otherAccountId },
          { requesterId: otherAccountId, addresseeId: accountId },
        ],
      },
    });
    if (row === null) return null;

    return {
      addresseeId: row.addresseeId,
      id: row.id,
      requesterId: row.requesterId,
      status: asStatus(row.status),
    };
  }

  async create(
    transaction: RlsTransactionClient,
    requesterId: string,
    addresseeId: string,
  ): Promise<string> {
    try {
      const row = await transaction.connection.create({
        data: { addresseeId, requesterId, status: "PENDING" },
        select: { id: true },
      });

      return row.id;
    } catch (error) {
      rethrowPersistenceError(error);
    }
  }

  async accept(
    transaction: RlsTransactionClient,
    connectionId: string,
    addresseeId: string,
    respondedAt: Date,
  ): Promise<boolean> {
    try {
      const result = await transaction.connection.updateMany({
        // Only the addressee, only from PENDING: the database's policy says the
        // same, this keeps a wrong id a plain "nothing to accept".
        where: { addresseeId, id: connectionId, status: "PENDING" },
        data: { respondedAt, status: "ACCEPTED" },
      });

      return result.count > 0;
    } catch (error) {
      rethrowPersistenceError(error);
    }
  }

  async declineIncoming(
    transaction: RlsTransactionClient,
    connectionId: string,
    addresseeId: string,
  ): Promise<boolean> {
    try {
      const result = await transaction.connection.deleteMany({
        where: { addresseeId, id: connectionId, status: "PENDING" },
      });

      return result.count > 0;
    } catch (error) {
      rethrowPersistenceError(error);
    }
  }

  async remove(
    transaction: RlsTransactionClient,
    connectionId: string,
    accountId: string,
  ): Promise<boolean> {
    try {
      const result = await transaction.connection.deleteMany({
        where: {
          id: connectionId,
          OR: [
            // my own pending request
            { requesterId: accountId, status: "PENDING" },
            // a Cadencer, whichever of us asked
            {
              status: "ACCEPTED",
              OR: [{ requesterId: accountId }, { addresseeId: accountId }],
            },
          ],
        },
      });

      return result.count > 0;
    } catch (error) {
      rethrowPersistenceError(error);
    }
  }

  async listMine(
    transaction: RlsTransactionClient,
  ): Promise<ConnectionListRow[]> {
    // private.my_connections (SECURITY DEFINER) returns the caller's own
    // connections with the other person's handle and name, nothing else.
    const rows = await transaction.$queryRaw<ListRowFromDatabase[]>`
      SELECT connection_id, status, is_requester, handle, display_name
      FROM private.my_connections()
      ORDER BY created_at DESC, connection_id`;

    return rows.map((row) => ({
      connectionId: row.connection_id,
      displayName: row.display_name,
      handle: row.handle,
      isRequester: row.is_requester,
      status: asStatus(row.status),
    }));
  }
}
