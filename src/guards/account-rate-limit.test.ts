import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
  CONNECTION_REQUEST_LIMIT_PER_WINDOW,
  CONNECTION_REQUEST_WINDOW_MS,
} from "../constants/connection.constants";
import {
  HANDLE_LIMIT_PER_WINDOW,
  HANDLE_THROTTLE_WINDOW_MS,
} from "../constants/handle.constants";
import {
  accountTracker,
  connectionRequestKey,
  sharedAccountKey,
} from "./account-rate-limit";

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

describe("connectionRequestKey", () => {
  it("is one counter per account for the whole route, whatever handler asks", () => {
    expect(
      connectionRequestKey(
        contextOf("create", "ConnectionController"),
        ACCOUNT_A,
        "default",
      ),
    ).toBe(
      connectionRequestKey(
        contextOf("other", "SomethingElse"),
        ACCOUNT_A,
        "default",
      ),
    );
  });

  it("differs from one account to the next", () => {
    const context = contextOf("create", "ConnectionController");

    expect(connectionRequestKey(context, ACCOUNT_A, "default")).not.toBe(
      connectionRequestKey(context, ACCOUNT_B, "default"),
    );
  });

  it("never collides with the handle lookup's counter for the same account", () => {
    const context = contextOf("create", "ConnectionController");

    expect(connectionRequestKey(context, ACCOUNT_A, "default")).not.toBe(
      sharedAccountKey(context, ACCOUNT_A, "default"),
    );
  });
});

describe("the two request budgets", () => {
  it("asking someone to connect is 30 a DAY per account (the owner's rule)", () => {
    expect(CONNECTION_REQUEST_LIMIT_PER_WINDOW).toBe(30);
    expect(CONNECTION_REQUEST_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("the handle lookup stays 30 a MINUTE: a different, shorter budget", () => {
    expect(HANDLE_LIMIT_PER_WINDOW).toBe(30);
    expect(HANDLE_THROTTLE_WINDOW_MS).toBe(60 * 1000);
    expect(CONNECTION_REQUEST_WINDOW_MS).toBeGreaterThan(
      HANDLE_THROTTLE_WINDOW_MS,
    );
  });
});
