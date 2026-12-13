import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { vi, type Mock } from "vitest";

/*
 * Test-only fake of the Supabase Auth client. Excluded from the production
 * build (see tsconfig.build.json).
 */

/** Distinctive values that must never appear in logs or error responses. */
export const CANARY = {
  email: "canary.user@example.test",
  password: "canary-password-9f3a-never-log",
  accessToken: "canary-access-token-4c1d",
  refreshToken: "canary-refresh-token-7b2e",
  rotatedRefreshToken: "canary-rotated-refresh-5a90",
} as const;

export const USER_ID = "30000000-0000-4000-8000-000000000001";

export function sessionFixture(overrides: Partial<Session> = {}): Session {
  return {
    access_token: CANARY.accessToken,
    refresh_token: CANARY.rotatedRefreshToken,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 1_800_000_000,
    user: {
      id: USER_ID,
      aud: "authenticated",
      email: CANARY.email,
      app_metadata: {},
      user_metadata: {},
      created_at: "2026-01-01T00:00:00Z",
    },
    ...overrides,
  };
}

/** What the code under test passes to `auth.verifyOtp` for an email code. */
export interface VerifyOtpParams {
  readonly email: string;
  readonly token: string;
  readonly type: string;
}

export interface FakeUpstream {
  /** Every client the code created, in order: one per operation. */
  readonly clients: object[];
  readonly factory: { create: ReturnType<typeof vi.fn> };
  readonly refreshSession: ReturnType<typeof vi.fn>;
  readonly signInWithPassword: ReturnType<typeof vi.fn>;
  readonly signOut: ReturnType<typeof vi.fn>;
  readonly verifyOtp: Mock<(params: VerifyOtpParams) => Promise<unknown>>;
}

/**
 * A factory whose clients all delegate to four shared mocks, so a test sets the
 * upstream's behaviour once and still sees how many clients were created. Using
 * the admin API throws, so any attempt fails loudly.
 */
export function createFakeUpstream(): FakeUpstream {
  const signInWithPassword = vi.fn();
  const refreshSession = vi.fn();
  const signOut = vi.fn();
  const verifyOtp = vi.fn<(params: VerifyOtpParams) => Promise<unknown>>();
  const clients: object[] = [];

  const factory = {
    create: vi.fn((): SupabaseClient => {
      const client = {
        auth: {
          signInWithPassword,
          refreshSession,
          signOut,
          verifyOtp,
          get admin(): never {
            throw new Error("The Supabase admin API must never be used");
          },
        },
      };
      clients.push(client);
      return client as unknown as SupabaseClient;
    }),
  };

  return {
    clients,
    factory,
    refreshSession,
    signInWithPassword,
    signOut,
    verifyOtp,
  };
}

export function signedIn(session: Session = sessionFixture()) {
  return { data: { user: session.user, session }, error: null };
}
