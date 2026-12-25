import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { accountTracker, sharedAccountKey } from "./account-rate-limit";

const ACCOUNT_A = "10000000-0000-4000-8000-00000000000a";
const ACCOUNT_B = "10000000-0000-4000-8000-00000000000b";

/** A context whose handler and class names differ, to prove the key ignores them. */
function contextOf(handlerName: string, className: string): ExecutionContext {
  return {
    getClass: () => ({ name: className }),
    getHandler: () => ({ name: handlerName }),
  } as unknown as ExecutionContext;
}

describe("accountTracker", () => {
  it("counts under the signed-in account, never the client IP", () => {
    expect(
      accountTracker({ auth: { accountId: ACCOUNT_A }, ip: "203.0.113.9" }),
    ).toBe(ACCOUNT_A);
  });

  it.each([
    ["no auth at all", {}],
    ["a null auth", { auth: null }],
    ["an auth without an account", { auth: {} }],
    ["an account that is not text", { auth: { accountId: 7 } }],
  ])(
    "refuses a request with %s rather than counting it under a shared key",
    (_why, request) => {
      expect(() => accountTracker({ ...request, ip: "203.0.113.9" })).toThrow(
        UnauthorizedException,
      );
    },
  );
});

describe("sharedAccountKey", () => {
  it("is the same for every route behind the limiter: one budget per account", () => {
    expect(
      sharedAccountKey(
        contextOf("getByHandle", "PeopleController"),
        ACCOUNT_A,
        "default",
      ),
    ).toBe(
      sharedAccountKey(
        contextOf("putHandle", "ProfileController"),
        ACCOUNT_A,
        "default",
      ),
    );
  });

  it("differs from one account to the next", () => {
    const context = contextOf("getByHandle", "PeopleController");

    expect(sharedAccountKey(context, ACCOUNT_A, "default")).not.toBe(
      sharedAccountKey(context, ACCOUNT_B, "default"),
    );
  });
});
