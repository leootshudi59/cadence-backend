import type {
  ConnectionListRow,
  ConnectionPair,
} from "../../domain/connections";
import type { RlsTransactionClient } from "../types";

/**
 * Cadencer connections between two accounts. Every method runs through RLS as
 * the signed-in account: it sees only the connections it is part of, and the
 * database refuses every other write, so the filters below are a second lock.
 */
export interface IConnectionRepository {
  /**
   * The account behind an EXACT handle (already normalized), or null: only a
   * handle the exact lookup can find. The id is for the insert and is never
   * returned to a client.
   */
  findTargetAccountId(
    transaction: RlsTransactionClient,
    handle: string,
  ): Promise<string | null>;

  /** The one row between the two accounts, whoever asked, or null. */
  findBetween(
    transaction: RlsTransactionClient,
    accountId: string,
    otherAccountId: string,
  ): Promise<ConnectionPair | null>;

  /**
   * Inserts a PENDING request from `requesterId` and returns its id. A pair
   * that already has a row raises `UniqueConstraintViolationError`.
   */
  create(
    transaction: RlsTransactionClient,
    requesterId: string,
    addresseeId: string,
  ): Promise<string>;

  /**
   * PENDING -> ACCEPTED, only when `addresseeId` is the addressee. False when
   * no such pending request exists (unknown, not theirs, or not pending).
   */
  accept(
    transaction: RlsTransactionClient,
    connectionId: string,
    addresseeId: string,
    respondedAt: Date,
  ): Promise<boolean>;

  /** Deletes a PENDING request addressed to `addresseeId`. False when none. */
  declineIncoming(
    transaction: RlsTransactionClient,
    connectionId: string,
    addresseeId: string,
  ): Promise<boolean>;

  /**
   * Deletes the caller's own PENDING request, or an ACCEPTED connection the
   * caller is part of. False when neither exists: an incoming pending request
   * is answered with decline, never removed here.
   */
  remove(
    transaction: RlsTransactionClient,
    connectionId: string,
    accountId: string,
  ): Promise<boolean>;

  /**
   * The caller's connections with the OTHER person's handle and display name,
   * newest first, through a narrow database function.
   */
  listMine(transaction: RlsTransactionClient): Promise<ConnectionListRow[]>;
}
