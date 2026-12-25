import { Injectable } from "@nestjs/common";
import type {
  IPersonRepository,
  PersonByHandle,
} from "../interfaces/IPersonRepository";
import type { RlsTransactionClient } from "../types";

@Injectable()
export class PrismaPersonRepository implements IPersonRepository {
  async findByHandle(
    transaction: RlsTransactionClient,
    handle: string,
  ): Promise<PersonByHandle | null> {
    // private.find_person_by_handle (SECURITY DEFINER) is the only way to read
    // another account's profile: exact equality, three columns, no pattern.
    const rows = await transaction.$queryRaw<
      { display_name: string; handle: string; is_self: boolean }[]
    >`SELECT handle, display_name, is_self
      FROM private.find_person_by_handle(${handle})`;

    const row = rows[0];
    if (row === undefined) return null;

    return {
      displayName: row.display_name,
      handle: row.handle,
      isSelf: row.is_self,
    };
  }
}
