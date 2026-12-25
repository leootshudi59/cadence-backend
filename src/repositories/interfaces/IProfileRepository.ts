import type { Profile } from "../../generated/prisma/client";
import type { RlsTransactionClient } from "../types";

export interface PutProfilePersistenceInput {
  accountId: string;
  avatarUrl: string | null;
  baseCurrency: string;
  displayName: string;
  email: string;
  homeIanaZone: string;
  locale: string;
}

export interface IProfileRepository {
  findById(
    transaction: RlsTransactionClient,
    accountId: string,
  ): Promise<Profile | null>;

  put(
    transaction: RlsTransactionClient,
    input: PutProfilePersistenceInput,
  ): Promise<Profile>;

  /**
   * Sets the account's handle (already normalized and checked) and frees the
   * old one in the same statement. Returns null when the account has no
   * profile. A handle another account holds raises
   * `UniqueConstraintViolationError`.
   */
  setHandle(
    transaction: RlsTransactionClient,
    accountId: string,
    handle: string,
  ): Promise<Profile | null>;
}
