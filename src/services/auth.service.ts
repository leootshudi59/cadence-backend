import { Injectable, Logger } from "@nestjs/common";
import {
  isAuthApiError,
  isAuthSessionMissingError,
  type Session,
} from "@supabase/supabase-js";
import type { RequestAuth } from "../auth/types";
import { SupabaseAuthClientFactory } from "../auth/supabase-auth-client.factory";
import { describeUpstreamFailure } from "../auth/upstream-failure";
import {
  AuthenticationFailedError,
  AuthRateLimitedError,
  AuthServiceUnavailableError,
} from "../domain/errors";
import { epochSecondsToUtcIso, utcIsoAfterNow } from "../domain/time";
import type {
  AuthSessionResponse,
  LoginBody,
  LogoutBody,
  RefreshBody,
  VerifyBody,
} from "../dtos/auth";

type AuthOperation = "login" | "refresh" | "logout" | "verify";

/**
 * Proxies login, refresh, logout and sign-up code verification to Supabase
 * Auth, so the web app never talks to Supabase itself.
 *
 * Each call builds its own short-lived Supabase client from the public anon key
 * (see {@link SupabaseAuthClientFactory}); nothing is shared between users.
 * Logging is limited to the operation, an HTTP status and an upstream error
 * code. It NEVER includes an email, a password, a token or an upstream error
 * message, which may repeat any of them.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(private readonly clientFactory: SupabaseAuthClientFactory) {}

  /**
   * Checks an email and password with Supabase and returns the new session.
   *
   * @throws AuthenticationFailedError For any credential problem, whichever it is.
   * @throws AuthRateLimitedError When Supabase itself is rate-limiting.
   * @throws AuthServiceUnavailableError When Supabase cannot be reached or
   *   answers unusably.
   */
  async login(input: LoginBody): Promise<AuthSessionResponse> {
    const client = this.clientFactory.create();
    const { data, error } = await this.call("login", () =>
      client.auth.signInWithPassword({
        email: input.email,
        password: input.password,
      }),
    );

    if (error !== null) throw this.translate("login", error);

    return this.toSession("login", data.session);
  }

  /**
   * Confirms a new account with the code the API emailed and returns its first
   * session. Supabase marks the email as confirmed and consumes the code, so a
   * code works once.
   *
   * A wrong code, an expired one, a code for an address with no pending
   * sign-up and a code that was already used all look the same.
   *
   * @throws AuthenticationFailedError For any code problem, whichever it is.
   * @throws AuthRateLimitedError When Supabase itself is rate-limiting.
   * @throws AuthServiceUnavailableError When Supabase cannot be reached or
   *   answers unusably.
   */
  async verify(input: VerifyBody): Promise<AuthSessionResponse> {
    const client = this.clientFactory.create();
    const { data, error } = await this.call("verify", () =>
      client.auth.verifyOtp({
        email: input.email,
        token: input.code,
        type: "signup",
      }),
    );

    if (error !== null) throw this.translate("verify", error);

    return this.toSession("verify", data.session);
  }

  /**
   * Trades a refresh token for a new session. Supabase rotates the refresh
   * token, so the one sent in is spent.
   *
   * @throws AuthenticationFailedError When the refresh token is not valid.
   * @throws AuthRateLimitedError When Supabase itself is rate-limiting.
   * @throws AuthServiceUnavailableError When Supabase cannot be reached.
   */
  async refresh(input: RefreshBody): Promise<AuthSessionResponse> {
    const client = this.clientFactory.create();
    const { data, error } = await this.call("refresh", () =>
      client.auth.refreshSession({ refresh_token: input.refreshToken }),
    );

    if (error !== null) throw this.translate("refresh", error);

    return this.toSession("refresh", data.session);
  }

  /**
   * Ends the session the refresh token belongs to, through that user's own
   * session: the token is first exchanged for a session, which is then signed
   * out with `scope: "local"`, so only this session is revoked and no admin or
   * service-role call is ever made. The refresh token is rejected afterwards.
   *
   * The refresh token must belong to the authenticated caller; anything else
   * is refused like an invalid token, so one account can never end another's
   * session.
   *
   * @throws AuthenticationFailedError When the refresh token is invalid or not
   *   the caller's.
   * @throws AuthRateLimitedError When Supabase itself is rate-limiting.
   * @throws AuthServiceUnavailableError When Supabase cannot be reached.
   */
  async logout(auth: RequestAuth, input: LogoutBody): Promise<void> {
    const client = this.clientFactory.create();
    const { data, error } = await this.call("logout", () =>
      client.auth.refreshSession({ refresh_token: input.refreshToken }),
    );

    if (error !== null) throw this.translate("logout", error);

    if (data.user?.id !== auth.userId) {
      throw new AuthenticationFailedError();
    }

    const signedOut = await this.call("logout", () =>
      client.auth.signOut({ scope: "local" }),
    );

    if (signedOut.error !== null)
      throw this.translate("logout", signedOut.error);
  }

  /** Runs one Supabase call; anything it throws counts as "unreachable". */
  private async call<T extends { readonly error: unknown }>(
    operation: AuthOperation,
    action: () => PromiseLike<T>,
  ): Promise<T> {
    try {
      return await action();
    } catch (error) {
      this.logUnavailable(operation, error);
      throw new AuthServiceUnavailableError();
    }
  }

  private translate(operation: AuthOperation, error: unknown): Error {
    if (isAuthApiError(error)) {
      if (error.status === 429) return new AuthRateLimitedError();

      // A 401 with no error code comes from the gateway, not from the auth
      // server: the anon key was rejected. That is OUR misconfiguration, not a
      // caller's bad credentials, and must not look like one.
      const rejectedApiKey = error.status === 401 && error.code === undefined;

      if (error.status >= 400 && error.status < 500 && !rejectedApiKey) {
        return new AuthenticationFailedError();
      }

      this.logUnavailable(operation, error);
      return new AuthServiceUnavailableError();
    }

    if (isAuthSessionMissingError(error)) {
      return new AuthenticationFailedError();
    }

    this.logUnavailable(operation, error);
    return new AuthServiceUnavailableError();
  }

  private toSession(
    operation: AuthOperation,
    session: Session | null,
  ): AuthSessionResponse {
    const email = session?.user.email;

    if (session === null || email === undefined || email.length === 0) {
      this.logUnavailable(operation, new Error("Incomplete session"));
      throw new AuthServiceUnavailableError();
    }

    return {
      accessToken: session.access_token,
      refreshToken: session.refresh_token,
      expiresAt:
        session.expires_at === undefined
          ? utcIsoAfterNow(session.expires_in)
          : epochSecondsToUtcIso(session.expires_at),
      user: { id: session.user.id, email },
    };
  }

  /**
   * Logs that an upstream call failed, from a fixed vocabulary only: the
   * operation, the error's class name, and Supabase's HTTP status and error
   * code when it gave them. The error MESSAGE is never logged, since it can
   * echo the email or a token.
   */
  private logUnavailable(operation: AuthOperation, error: unknown): void {
    this.logger.error(
      `Supabase Auth ${operation} failed ${describeUpstreamFailure(error)}`,
    );
  }
}
