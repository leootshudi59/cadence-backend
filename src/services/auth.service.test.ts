import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from "@supabase/supabase-js";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import {
  CANARY,
  createFakeUpstream,
  sessionFixture,
  signedIn,
  USER_ID,
} from "../auth/testing/fake-supabase-auth";
import type { SupabaseAuthClientFactory } from "../auth/supabase-auth-client.factory";
import {
  AuthenticationFailedError,
  AuthRateLimitedError,
  AuthServiceUnavailableError,
} from "../domain/errors";
import { SIGNUP_CANARY } from "../signup/testing/fake-supabase-admin";
import { AuthService } from "./auth.service";

const caller: RequestAuth = {
  accountId: USER_ID,
  claims: {
    aud: "authenticated",
    exp: 4_102_444_800,
    iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
    role: "authenticated",
    sub: USER_ID,
  },
  travelerProfileId: null,
  userId: USER_ID,
};

const credentials = { email: CANARY.email, password: CANARY.password };

function setup() {
  const upstream = createFakeUpstream();
  const service = new AuthService(
    upstream.factory as unknown as SupabaseAuthClientFactory,
  );

  return { service, upstream };
}

function failure(error: unknown) {
  return { data: { user: null, session: null }, error };
}

/** The upstream outcomes that mean "these credentials / this token are no good". */
const refusals: [string, unknown][] = [
  [
    "400 invalid_credentials",
    new AuthApiError("Invalid login credentials", 400, "invalid_credentials"),
  ],
  [
    "400 email_not_confirmed",
    new AuthApiError("Email not confirmed", 400, "email_not_confirmed"),
  ],
  [
    "400 refresh_token_not_found",
    new AuthApiError("Invalid Refresh Token", 400, "refresh_token_not_found"),
  ],
  [
    "400 refresh_token_already_used",
    new AuthApiError("Already used", 400, "refresh_token_already_used"),
  ],
  ["401 bad_jwt", new AuthApiError("bad jwt", 401, "bad_jwt")],
  ["403 user_banned", new AuthApiError("User is banned", 403, "user_banned")],
  [
    "422 validation_failed",
    new AuthApiError("Invalid", 422, "validation_failed"),
  ],
  ["session missing", new AuthSessionMissingError()],
];

/** The upstream outcomes that mean "the identity provider is the problem". */
const outages: [string, unknown][] = [
  [
    "500 unexpected_failure",
    new AuthApiError("boom", 500, "unexpected_failure"),
  ],
  ["502 gateway", new AuthRetryableFetchError("bad gateway", 502)],
  ["unreachable (status 0)", new AuthRetryableFetchError("fetch failed", 0)],
  ["unknown auth error", new AuthUnknownError("???", new Error("x"))],
  ["a plain error", new Error("boom")],
  [
    "401 with no code: the API key was rejected",
    new AuthApiError("Invalid API key", 401, undefined),
  ],
];

describe("AuthService", () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((...args) => {
      logged.push(args.map(String).join(" "));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("login", () => {
    it("returns the session in the API's own shape", async () => {
      const { service, upstream } = setup();
      upstream.signInWithPassword.mockResolvedValue(signedIn());

      await expect(service.login(credentials)).resolves.toEqual({
        accessToken: CANARY.accessToken,
        refreshToken: CANARY.rotatedRefreshToken,
        expiresAt: "2027-01-15T08:00:00.000Z",
        user: { id: USER_ID, email: CANARY.email },
      });
      expect(upstream.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
        email: CANARY.email,
        password: CANARY.password,
      });
    });

    it("derives the expiry from expires_in when Supabase gives no expires_at", async () => {
      vi.useFakeTimers();
      vi.setSystemTime("2027-03-01T10:00:00Z");
      const { service, upstream } = setup();
      const withoutExpiry = sessionFixture({ expires_in: 3600 });
      delete withoutExpiry.expires_at;
      upstream.signInWithPassword.mockResolvedValue(signedIn(withoutExpiry));

      const session = await service.login(credentials);

      expect(session.expiresAt).toBe("2027-03-01T11:00:00.000Z");
    });

    it.each(refusals)(
      "refuses with one generic error on %s",
      async (_label, error) => {
        const { service, upstream } = setup();
        upstream.signInWithPassword.mockResolvedValue(failure(error));

        await expect(service.login(credentials)).rejects.toBeInstanceOf(
          AuthenticationFailedError,
        );
      },
    );

    it("gives every refusal the same error, so nothing tells accounts apart", async () => {
      const messages = new Set<string>();

      for (const [, error] of refusals) {
        const { service, upstream } = setup();
        upstream.signInWithPassword.mockResolvedValue(failure(error));
        const rejection = await service
          .login(credentials)
          .catch((e: Error) => e);
        messages.add(
          `${(rejection as Error).name}|${(rejection as Error).message}`,
        );
      }

      expect(messages.size).toBe(1);
    });

    it.each(outages)(
      "reports the identity provider as unavailable on %s",
      async (_label, error) => {
        const { service, upstream } = setup();
        upstream.signInWithPassword.mockResolvedValue(failure(error));

        await expect(service.login(credentials)).rejects.toBeInstanceOf(
          AuthServiceUnavailableError,
        );
      },
    );

    it("reports Supabase's own rate limit as rate limited", async () => {
      const { service, upstream } = setup();
      upstream.signInWithPassword.mockResolvedValue(
        failure(new AuthApiError("slow down", 429, "over_request_rate_limit")),
      );

      await expect(service.login(credentials)).rejects.toBeInstanceOf(
        AuthRateLimitedError,
      );
    });

    it("treats a call that throws (network down, timeout) as unavailable", async () => {
      const { service, upstream } = setup();
      upstream.signInWithPassword.mockRejectedValue(
        new TypeError("fetch failed"),
      );

      await expect(service.login(credentials)).rejects.toBeInstanceOf(
        AuthServiceUnavailableError,
      );
    });

    it("treats a success with no session or no email as unavailable, not as a login", async () => {
      const { service, upstream } = setup();

      upstream.signInWithPassword.mockResolvedValueOnce({
        data: { user: null, session: null },
        error: null,
      });
      await expect(service.login(credentials)).rejects.toBeInstanceOf(
        AuthServiceUnavailableError,
      );

      const full = sessionFixture();
      const userWithoutEmail = { ...full.user };
      delete userWithoutEmail.email;
      upstream.signInWithPassword.mockResolvedValueOnce(
        signedIn({ ...full, user: userWithoutEmail }),
      );
      await expect(service.login(credentials)).rejects.toBeInstanceOf(
        AuthServiceUnavailableError,
      );
    });
  });

  describe("refresh", () => {
    it("returns the new session", async () => {
      const { service, upstream } = setup();
      upstream.refreshSession.mockResolvedValue(signedIn());

      await expect(
        service.refresh({ refreshToken: CANARY.refreshToken }),
      ).resolves.toMatchObject({
        accessToken: CANARY.accessToken,
        refreshToken: CANARY.rotatedRefreshToken,
        user: { id: USER_ID, email: CANARY.email },
      });
      expect(upstream.refreshSession).toHaveBeenCalledExactlyOnceWith({
        refresh_token: CANARY.refreshToken,
      });
    });

    it.each(refusals)(
      "refuses an invalid refresh token on %s",
      async (_label, error) => {
        const { service, upstream } = setup();
        upstream.refreshSession.mockResolvedValue(failure(error));

        await expect(
          service.refresh({ refreshToken: CANARY.refreshToken }),
        ).rejects.toBeInstanceOf(AuthenticationFailedError);
      },
    );

    it.each(outages)(
      "reports the identity provider as unavailable on %s",
      async (_label, error) => {
        const { service, upstream } = setup();
        upstream.refreshSession.mockResolvedValue(failure(error));

        await expect(
          service.refresh({ refreshToken: CANARY.refreshToken }),
        ).rejects.toBeInstanceOf(AuthServiceUnavailableError);
      },
    );
  });

  describe("logout", () => {
    it("exchanges the refresh token for a session, then signs that session out locally", async () => {
      const { service, upstream } = setup();
      upstream.refreshSession.mockResolvedValue(signedIn());
      upstream.signOut.mockResolvedValue({ error: null });

      await expect(
        service.logout(caller, { refreshToken: CANARY.refreshToken }),
      ).resolves.toBeUndefined();

      expect(upstream.refreshSession).toHaveBeenCalledExactlyOnceWith({
        refresh_token: CANARY.refreshToken,
      });
      expect(upstream.signOut).toHaveBeenCalledExactlyOnceWith({
        scope: "local",
      });
      expect(upstream.refreshSession.mock.invocationCallOrder[0]).toBeLessThan(
        upstream.signOut.mock.invocationCallOrder[0] ?? 0,
      );
      // Both calls ran on the same client: the user's own session, not an admin one.
      expect(upstream.clients).toHaveLength(1);
    });

    it("never uses the admin API", async () => {
      // The fake's `admin` property throws; a call through it would reject.
      const { service, upstream } = setup();
      upstream.refreshSession.mockResolvedValue(signedIn());
      upstream.signOut.mockResolvedValue({ error: null });

      await expect(
        service.logout(caller, { refreshToken: CANARY.refreshToken }),
      ).resolves.toBeUndefined();
    });

    it("refuses a refresh token that belongs to someone else, without signing anything out", async () => {
      const { service, upstream } = setup();
      const stranger = sessionFixture();
      upstream.refreshSession.mockResolvedValue(
        signedIn({
          ...stranger,
          user: {
            ...stranger.user,
            id: "30000000-0000-4000-8000-0000000000ff",
          },
        }),
      );

      await expect(
        service.logout(caller, { refreshToken: CANARY.refreshToken }),
      ).rejects.toBeInstanceOf(AuthenticationFailedError);
      expect(upstream.signOut).not.toHaveBeenCalled();
    });

    it("refuses an invalid refresh token without signing anything out", async () => {
      const { service, upstream } = setup();
      upstream.refreshSession.mockResolvedValue(
        failure(new AuthApiError("nope", 400, "refresh_token_not_found")),
      );

      await expect(
        service.logout(caller, { refreshToken: CANARY.refreshToken }),
      ).rejects.toBeInstanceOf(AuthenticationFailedError);
      expect(upstream.signOut).not.toHaveBeenCalled();
    });

    it("reports an outage while revoking as unavailable", async () => {
      const { service, upstream } = setup();
      upstream.refreshSession.mockResolvedValue(signedIn());
      upstream.signOut.mockResolvedValue({
        error: new AuthRetryableFetchError("fetch failed", 0),
      });

      await expect(
        service.logout(caller, { refreshToken: CANARY.refreshToken }),
      ).rejects.toBeInstanceOf(AuthServiceUnavailableError);
    });
  });

  describe("verify", () => {
    const verification = { email: CANARY.email, code: SIGNUP_CANARY.code };

    it("confirms the sign-up with the emailed code and returns the session", async () => {
      const { service, upstream } = setup();
      upstream.verifyOtp.mockResolvedValue(signedIn());

      await expect(service.verify(verification)).resolves.toEqual({
        accessToken: CANARY.accessToken,
        refreshToken: CANARY.rotatedRefreshToken,
        expiresAt: "2027-01-15T08:00:00.000Z",
        user: { id: USER_ID, email: CANARY.email },
      });
      // Always a sign-up code: never a magic-link or recovery one.
      expect(upstream.verifyOtp).toHaveBeenCalledExactlyOnceWith({
        email: CANARY.email,
        token: SIGNUP_CANARY.code,
        type: "signup",
      });
    });

    it.each([
      [
        "403 otp_expired (wrong, expired, used or unknown)",
        new AuthApiError("Token has expired or is invalid", 403, "otp_expired"),
      ],
      ...refusals,
    ])("answers %s with an authentication failure", async (_label, error) => {
      const { service, upstream } = setup();
      upstream.verifyOtp.mockResolvedValue(failure(error));

      await expect(service.verify(verification)).rejects.toBeInstanceOf(
        AuthenticationFailedError,
      );
    });

    it("gives a wrong code and an unknown address the very same error", async () => {
      const { service, upstream } = setup();
      const errors = new Set<string>();

      for (const code of ["otp_expired", "user_not_found"]) {
        upstream.verifyOtp.mockResolvedValue(
          failure(new AuthApiError("x", 403, code)),
        );
        const error = await service
          .verify(verification)
          .catch((e: unknown) => e);
        errors.add(`${(error as Error).name}:${(error as Error).message}`);
      }

      expect(errors.size).toBe(1);
    });

    it.each(outages)("answers %s as unavailable", async (_label, error) => {
      const { service, upstream } = setup();
      upstream.verifyOtp.mockResolvedValue(failure(error));

      await expect(service.verify(verification)).rejects.toBeInstanceOf(
        AuthServiceUnavailableError,
      );
    });

    it("reports Supabase's own rate limit as rate limited", async () => {
      const { service, upstream } = setup();
      upstream.verifyOtp.mockResolvedValue(
        failure(new AuthApiError("slow", 429, "over_request_rate_limit")),
      );

      await expect(service.verify(verification)).rejects.toBeInstanceOf(
        AuthRateLimitedError,
      );
    });

    it("treats a success with no session as unavailable, not as a login", async () => {
      const { service, upstream } = setup();
      upstream.verifyOtp.mockResolvedValue({
        data: { user: null, session: null },
        error: null,
      });

      await expect(service.verify(verification)).rejects.toBeInstanceOf(
        AuthServiceUnavailableError,
      );
    });

    it("never uses the admin API and builds a fresh client", async () => {
      const { service, upstream } = setup();
      upstream.verifyOtp.mockResolvedValue(signedIn());

      await service.verify(verification);
      await service.verify(verification);

      expect(upstream.factory.create).toHaveBeenCalledTimes(2);
      expect(new Set(upstream.clients).size).toBe(2);
    });

    it("never logs the email, the code or a token, even when the upstream error echoes them", async () => {
      const { service, upstream } = setup();
      const echo = Object.values(SIGNUP_CANARY).join(" ");

      upstream.verifyOtp.mockResolvedValue(
        failure(new AuthApiError(echo, 500, "unexpected_failure")),
      );
      await service.verify(verification).catch(() => undefined);
      upstream.verifyOtp.mockRejectedValue(new Error(echo));
      await service.verify(verification).catch(() => undefined);

      expect(logged).toEqual([
        "Supabase Auth verify failed (AuthApiError, status=500, code=unexpected_failure)",
        "Supabase Auth verify failed (Error, status=none, code=none)",
      ]);
    });

    it("does not log at all when the code is simply wrong", async () => {
      const { service, upstream } = setup();
      upstream.verifyOtp.mockResolvedValue(
        failure(new AuthApiError("expired", 403, "otp_expired")),
      );

      await service.verify(verification).catch(() => undefined);

      expect(logged).toEqual([]);
    });
  });

  describe("sessions are never shared", () => {
    it("builds a fresh client for every operation", async () => {
      const { service, upstream } = setup();
      upstream.signInWithPassword.mockResolvedValue(signedIn());
      upstream.refreshSession.mockResolvedValue(signedIn());

      await service.login(credentials);
      await service.login({ email: "second@example.test", password: "other" });
      await service.refresh({ refreshToken: CANARY.refreshToken });

      expect(upstream.factory.create).toHaveBeenCalledTimes(3);
      expect(new Set(upstream.clients).size).toBe(3);
    });
  });

  describe("logging", () => {
    const everything = (): string => logged.join("\n");

    it("logs an outage from a fixed vocabulary: operation, class, status and code", async () => {
      const { service, upstream } = setup();
      upstream.signInWithPassword.mockResolvedValue(
        failure(new AuthApiError("boom", 500, "unexpected_failure")),
      );

      await service.login(credentials).catch(() => undefined);

      expect(logged).toEqual([
        "Supabase Auth login failed (AuthApiError, status=500, code=unexpected_failure)",
      ]);
    });

    it("never logs the email, password or a token, even when the upstream error echoes them", async () => {
      const { service, upstream } = setup();
      const echo = `${CANARY.email} ${CANARY.password} ${CANARY.accessToken} ${CANARY.refreshToken}`;

      upstream.signInWithPassword.mockResolvedValue(
        failure(new AuthApiError(echo, 500, "unexpected_failure")),
      );
      await service.login(credentials).catch(() => undefined);

      upstream.signInWithPassword.mockRejectedValue(new Error(echo));
      await service.login(credentials).catch(() => undefined);

      upstream.refreshSession.mockResolvedValue(
        failure(new AuthRetryableFetchError(echo, 0)),
      );
      await service
        .refresh({ refreshToken: CANARY.refreshToken })
        .catch(() => undefined);
      await service
        .logout(caller, { refreshToken: CANARY.refreshToken })
        .catch(() => undefined);

      expect(logged.length).toBeGreaterThan(0);
      for (const secret of Object.values(CANARY)) {
        expect(everything()).not.toContain(secret);
      }
    });

    it("does not log at all when credentials are simply wrong", async () => {
      const { service, upstream } = setup();
      upstream.signInWithPassword.mockResolvedValue(
        failure(
          new AuthApiError(
            "Invalid login credentials",
            400,
            "invalid_credentials",
          ),
        ),
      );

      await service.login(credentials).catch(() => undefined);

      expect(logged).toEqual([]);
    });
  });
});
