import type { RlsTransactionClient } from "../types";

/** What an exact handle lookup returns: nothing else about the person. */
export interface PersonByHandle {
  readonly displayName: string;
  readonly handle: string;
  readonly isSelf: boolean;
}

export interface IPersonRepository {
  /**
   * The person whose handle is EXACTLY `handle` (already normalized), or null.
   * Only for an account that has a linked traveler.
   */
  findByHandle(
    transaction: RlsTransactionClient,
    handle: string,
  ): Promise<PersonByHandle | null>;
}
