import { Inject, Injectable } from "@nestjs/common";
import type { RequestAuth } from "../auth/types";
import { PERSON_REPOSITORY } from "../constants/repository-tokens.constants";
import { NotFoundError } from "../domain/errors";
import { checkHandle } from "../domain/handles";
import type {
  IPersonRepository,
  PersonByHandle,
} from "../repositories/interfaces/IPersonRepository";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";

@Injectable()
export class PeopleService {
  constructor(
    @Inject(PERSON_REPOSITORY)
    private readonly personRepository: IPersonRepository,
    private readonly rlsUnitOfWork: RlsUnitOfWork,
  ) {}

  /**
   * Finds the person whose handle is EXACTLY the normalized one: never a prefix,
   * a near match or a list.
   *
   * A handle that is malformed or reserved, one nobody holds, and one held by an
   * account with no traveler all answer the same `404 HANDLE_NOT_FOUND`, so the
   * answer never says which rule a guess broke. The handle is not logged.
   *
   * @throws NotFoundError for every case above.
   */
  async findByHandle(
    auth: RequestAuth,
    rawHandle: string,
  ): Promise<PersonByHandle> {
    const checked = checkHandle(rawHandle);
    if (checked.kind !== "valid") throw new NotFoundError("Handle");

    const person = await this.rlsUnitOfWork.execute(auth, (transaction) =>
      this.personRepository.findByHandle(transaction, checked.handle),
    );
    if (person === null) throw new NotFoundError("Handle");

    return person;
  }
}
