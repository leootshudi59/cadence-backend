import { Module } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import {
  HANDLE_LIMIT_PER_WINDOW,
  HANDLE_THROTTLE_WINDOW_MS,
} from "../constants/handle.constants";
import { accountTracker, sharedAccountKey } from "../guards/account-rate-limit";

/**
 * The per-account request budget behind the handle routes. Declared once and
 * imported by each module that uses it, so they all share ONE counter store
 * (and therefore one budget per account). Use it with `@UseGuards(ThrottlerGuard)`
 * AFTER the global auth guard has run, which is always the case.
 */
const accountThrottler = ThrottlerModule.forRoot({
  throttlers: [
    { limit: HANDLE_LIMIT_PER_WINDOW, ttl: HANDLE_THROTTLE_WINDOW_MS },
  ],
  getTracker: accountTracker,
  generateKey: sharedAccountKey,
});

@Module({
  imports: [accountThrottler],
  exports: [accountThrottler],
})
export class AccountRateLimitModule {}
