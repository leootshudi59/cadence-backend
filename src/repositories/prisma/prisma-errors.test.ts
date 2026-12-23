import { describe, expect, it } from "vitest";
import {
  ForbiddenActionError,
  UniqueConstraintViolationError,
} from "../../domain/errors";
import { Prisma } from "../../generated/prisma";
import { rethrowPersistenceError } from "./prisma-errors";

function caught(error: unknown): unknown {
  try {
    rethrowPersistenceError(error);
  } catch (thrown) {
    return thrown;
  }

  return undefined;
}

describe("rethrowPersistenceError", () => {
  it("turns a unique violation into the neutral signal", () => {
    const error = new Prisma.PrismaClientKnownRequestError("dup", {
      code: "P2002",
      clientVersion: "test",
    });

    expect(caught(error)).toBeInstanceOf(UniqueConstraintViolationError);
  });

  it.each([
    'new row violates row-level security policy for table "trip_participants"',
    "ERROR: 42501 insufficient privilege",
  ])(
    "turns the database refusing a row (%s) into a 403 without passing its text on",
    (message) => {
      const thrown = caught(new Error(message));

      expect(thrown).toBeInstanceOf(ForbiddenActionError);
      expect((thrown as Error).message).not.toContain("trip_participants");
    },
  );

  it("leaves any other failure alone", () => {
    const failure = new Error("connection reset");

    expect(caught(failure)).toBe(failure);
  });
});
