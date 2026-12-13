import {
  Module,
  type MiddlewareConsumer,
  type NestModule,
  type NestMiddleware,
} from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import type { NextFunction, Request, Response } from "express";
import { SupabaseAuthClientFactory } from "../auth/supabase-auth-client.factory";
import { SupabaseJwtVerifier } from "../auth/supabase-jwt-verifier";
import {
  AUTH_LOGIN_LIMIT_PER_WINDOW,
  AUTH_THROTTLE_WINDOW_MS,
} from "../constants/auth.constants";
import { AuthController } from "../controllers/auth.controller";
import { SupabaseAuthGuard } from "../guards/supabase-auth.guard";
import { AuthService } from "../services/auth.service";
import { SignupModule } from "../signup/signup.module";
import { DatabaseModule } from "./database.module";

/**
 * Marks every response of the auth routes — successes and errors alike, since
 * it runs before the guards — as uncacheable: they carry or concern tokens.
 */
class NoStoreMiddleware implements NestMiddleware {
  use(_request: Request, response: Response, next: NextFunction): void {
    response.setHeader("Cache-Control", "no-store");
    next();
  }
}

@Module({
  imports: [
    DatabaseModule,
    // Brings in SignupService only: the service-role client stays private to it.
    SignupModule,
    // The module-wide default; each auth route sets its own limit. The guard is
    // attached to AuthController only, so nothing else is rate-limited.
    ThrottlerModule.forRoot({
      throttlers: [
        { limit: AUTH_LOGIN_LIMIT_PER_WINDOW, ttl: AUTH_THROTTLE_WINDOW_MS },
      ],
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    SupabaseAuthClientFactory,
    SupabaseJwtVerifier,
    SupabaseAuthGuard,
  ],
  exports: [SupabaseJwtVerifier, SupabaseAuthGuard],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(NoStoreMiddleware).forRoutes(AuthController);
  }
}
