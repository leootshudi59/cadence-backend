import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiNoContentResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { ZodResponse } from "nestjs-zod";
import type { RequestAuth } from "../auth/types";
import {
  AUTH_LOGIN_LIMIT_PER_WINDOW,
  AUTH_LOGOUT_LIMIT_PER_WINDOW,
  AUTH_REFRESH_LIMIT_PER_WINDOW,
  AUTH_THROTTLE_WINDOW_MS,
  SIGNUP_LIMIT_PER_WINDOW,
  SIGNUP_RESEND_LIMIT_PER_WINDOW,
  SIGNUP_THROTTLE_WINDOW_MS,
  VERIFY_LIMIT_PER_WINDOW,
  VERIFY_THROTTLE_WINDOW_MS,
} from "../constants/auth.constants";
import {
  ApiProtectedOperation,
  ApiPublicOperation,
} from "../decorators/api-operation.decorator";
import { CurrentAuth } from "../decorators/current-auth.decorator";
import { Public } from "../decorators/public.decorator";
import {
  AuthSessionResponseDto,
  LoginDto,
  LogoutDto,
  RefreshDto,
  ResendDto,
  SignupAcceptedResponseDto,
  SignupDto,
  VerifyDto,
  type AuthSessionResponse,
  type SignupAcceptedResponse,
} from "../dtos/auth";
import { ErrorResponseDto } from "../dtos/common";
import { AuthService } from "../services/auth.service";
import { SignupService } from "../signup/signup.service";

/**
 * The web app's only way to sign up and sign in: it sends credentials here,
 * this API talks to Supabase Auth, and the web app never contacts Supabase.
 * Tokens it returns are ordinary Supabase JWTs, verified by the same global
 * guard as ever.
 *
 * The throttler guard is attached to THIS controller only, per client IP; no
 * other route is rate-limited.
 */
@ApiTags("auth")
@UseGuards(ThrottlerGuard)
@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly signupService: SignupService,
  ) {}

  @Post("signup")
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({
    default: {
      limit: SIGNUP_LIMIT_PER_WINDOW,
      ttl: SIGNUP_THROTTLE_WINDOW_MS,
    },
  })
  @ApiPublicOperation(
    {
      operationId: "signup",
      summary: "Start a sign-up: a verification code is emailed to the address",
    },
    { documentUnauthorized: false },
  )
  @ZodResponse({
    type: SignupAcceptedResponseDto,
    status: HttpStatus.ACCEPTED,
  })
  async signup(@Body() input: SignupDto): Promise<SignupAcceptedResponse> {
    await this.signupService.signup(input);

    // The same answer whether or not an email was sent, so it never reveals
    // whether the address already has an account.
    return { status: "verification_sent" };
  }

  @Post("signup/resend")
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({
    default: {
      limit: SIGNUP_RESEND_LIMIT_PER_WINDOW,
      ttl: SIGNUP_THROTTLE_WINDOW_MS,
    },
  })
  @ApiPublicOperation(
    {
      operationId: "resendSignupCode",
      summary:
        "Email a new verification code to a sign-up that is not yet verified",
    },
    { documentUnauthorized: false },
  )
  @ZodResponse({
    type: SignupAcceptedResponseDto,
    status: HttpStatus.ACCEPTED,
  })
  async resendSignupCode(
    @Body() input: ResendDto,
  ): Promise<SignupAcceptedResponse> {
    await this.signupService.resend(input);

    return { status: "verification_sent" };
  }

  @Post("verify")
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({
    default: {
      limit: VERIFY_LIMIT_PER_WINDOW,
      ttl: VERIFY_THROTTLE_WINDOW_MS,
    },
  })
  @ApiPublicOperation({
    operationId: "verifySignup",
    summary: "Confirm a sign-up with the emailed code and receive a session",
  })
  @ZodResponse({ type: AuthSessionResponseDto, status: HttpStatus.OK })
  verify(@Body() input: VerifyDto): Promise<AuthSessionResponse> {
    return this.authService.verify(input);
  }

  @Post("login")
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({
    default: {
      limit: AUTH_LOGIN_LIMIT_PER_WINDOW,
      ttl: AUTH_THROTTLE_WINDOW_MS,
    },
  })
  @ApiPublicOperation({
    operationId: "login",
    summary: "Sign in with an email and password and receive a session",
  })
  @ZodResponse({ type: AuthSessionResponseDto, status: HttpStatus.OK })
  login(@Body() input: LoginDto): Promise<AuthSessionResponse> {
    return this.authService.login(input);
  }

  @Post("refresh")
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({
    default: {
      limit: AUTH_REFRESH_LIMIT_PER_WINDOW,
      ttl: AUTH_THROTTLE_WINDOW_MS,
    },
  })
  @ApiPublicOperation({
    operationId: "refreshSession",
    summary: "Exchange a refresh token for a new session",
  })
  @ZodResponse({ type: AuthSessionResponseDto, status: HttpStatus.OK })
  refresh(@Body() input: RefreshDto): Promise<AuthSessionResponse> {
    return this.authService.refresh(input);
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({
    default: {
      limit: AUTH_LOGOUT_LIMIT_PER_WINDOW,
      ttl: AUTH_THROTTLE_WINDOW_MS,
    },
  })
  @ApiProtectedOperation({
    operationId: "logout",
    summary: "End the session a refresh token belongs to",
  })
  @ApiNoContentResponse({ description: "The session was revoked" })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  @ApiResponse({ status: 503, type: ErrorResponseDto })
  async logout(
    @CurrentAuth() auth: RequestAuth,
    @Body() input: LogoutDto,
  ): Promise<void> {
    await this.authService.logout(auth, input);
  }
}
