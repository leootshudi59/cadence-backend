import { Module } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import {
  CONNECTION_REQUEST_LIMIT_PER_WINDOW,
  CONNECTION_REQUEST_WINDOW_MS,
} from "../constants/connection.constants";
import {
  accountTracker,
  connectionRequestKey,
} from "../guards/account-rate-limit";

/**
 * The daily per-account budget for `POST /connections`: its own counter store,
 * apart from the per-minute handle budget (`AccountRateLimitModule`), so one
 * never uses up the other. Use it with `@UseGuards(ThrottlerGuard)` after the
 * global auth guard.
 */
const connectionRequestThrottler = ThrottlerModule.forRoot({
  throttlers: [
    {
      limit: CONNECTION_REQUEST_LIMIT_PER_WINDOW,
      ttl: CONNECTION_REQUEST_WINDOW_MS,
    },
  ],
  getTracker: accountTracker,
  generateKey: connectionRequestKey,
});

@Module({
  imports: [connectionRequestThrottler],
  exports: [connectionRequestThrottler],
})
export class ConnectionRequestRateLimitModule {}
