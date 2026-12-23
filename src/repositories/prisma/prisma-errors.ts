import {
  ForbiddenActionError,
  UniqueConstraintViolationError,
} from "../../domain/errors";
import { Prisma } from "../../generated/prisma";

export function rethrowPersistenceError(error: unknown): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  ) {
    throw new UniqueConstraintViolationError();
  }

  // A row the database's access rules refuse is the caller's lack of
  // permission, not a server fault; the database's own text is not passed on.
  if (
    error instanceof Error &&
    /row-level security|42501/i.test(error.message)
  ) {
    throw new ForbiddenActionError();
  }

  throw error;
}
