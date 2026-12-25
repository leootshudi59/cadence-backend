import { Injectable } from "@nestjs/common";
import type { Profile } from "../../generated/prisma/client";
import type {
  IProfileRepository,
  PutProfilePersistenceInput,
} from "../interfaces/IProfileRepository";
import type { RlsTransactionClient } from "../types";
import { rethrowPersistenceError } from "./prisma-errors";

@Injectable()
export class PrismaProfileRepository implements IProfileRepository {
  findById(
    transaction: RlsTransactionClient,
    accountId: string,
  ): Promise<Profile | null> {
    return transaction.profile.findUnique({ where: { id: accountId } });
  }

  async put(
    transaction: RlsTransactionClient,
    input: PutProfilePersistenceInput,
  ): Promise<Profile> {
    try {
      return await transaction.profile.upsert({
        where: { id: input.accountId },
        create: {
          id: input.accountId,
          email: input.email,
          displayName: input.displayName,
          avatarUrl: input.avatarUrl,
          locale: input.locale,
          homeIanaZone: input.homeIanaZone,
          baseCurrency: input.baseCurrency,
        },
        update: {
          email: input.email,
          displayName: input.displayName,
          avatarUrl: input.avatarUrl,
          locale: input.locale,
          homeIanaZone: input.homeIanaZone,
          baseCurrency: input.baseCurrency,
        },
      });
    } catch (error) {
      rethrowPersistenceError(error);
    }
  }

  async setHandle(
    transaction: RlsTransactionClient,
    accountId: string,
    handle: string,
  ): Promise<Profile | null> {
    try {
      // Only the handle column is written, so a unique violation here can only
      // be the handle's own index. updateMany: a missing profile is a count of
      // 0 (RLS also hides every other account's row), not an exception.
      const { count } = await transaction.profile.updateMany({
        where: { id: accountId },
        data: { handle },
      });
      if (count === 0) return null;

      return await transaction.profile.findUnique({ where: { id: accountId } });
    } catch (error) {
      rethrowPersistenceError(error);
    }
  }
}
