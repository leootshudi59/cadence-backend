import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";

/**
 * The rate limiter counts per signed-in ACCOUNT, not per client IP: the global
 * auth guard has already put `request.auth` there. Without it the request is
 * refused rather than counted under some shared key, so a route can never be
 * left unlimited by a missing identity.
 */
export function accountTracker(request: Record<string, unknown>): string {
  const auth = request["auth"];

  if (
    typeof auth === "object" &&
    auth !== null &&
    "accountId" in auth &&
    typeof auth.accountId === "string"
  ) {
    return auth.accountId;
  }

  throw new UnauthorizedException("Unauthorized");
}

/**
 * ONE counter per account for every route behind this limiter (the handle
 * lookup and setting a handle): the key holds no route or controller name, so
 * the routes share the same budget and alternating between them gains nothing.
 */
export function sharedAccountKey(
  _context: ExecutionContext,
  tracker: string,
  throttlerName: string,
): string {
  return `account-handles:${throttlerName}:${tracker}`;
}

/**
 * The counter of connection requests: one per account for the whole route, with
 * its own prefix so it can never be mistaken for the handle lookup's counter
 * (they also live in separate stores).
 */
export function connectionRequestKey(
  _context: ExecutionContext,
  tracker: string,
  throttlerName: string,
): string {
  return `account-connection-requests:${throttlerName}:${tracker}`;
}
