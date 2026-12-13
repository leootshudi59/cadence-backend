import type { User } from "@supabase/supabase-js";
import { vi, type Mock } from "vitest";
import { CANARY } from "../../auth/testing/fake-supabase-auth";
import type { EmailMessage, EmailSender } from "../../email/email-sender";

/*
 * Test-only fakes for the sign-up service. Excluded from the production build
 * (see tsconfig.build.json).
 */

/** Distinctive values that must never appear in logs or error responses. */
export const SIGNUP_CANARY = {
  ...CANARY,
  /** The one-time code `generateLink` returns for the sign-up. */
  code: "739104",
  /** The one-time code of the recovery link the resend probe generates. */
  probeCode: "518260",
  serviceRoleKey: "canary-service-role-key-8d41-never-log",
} as const;

export const NEW_USER_ID = "40000000-0000-4000-8000-000000000001";

/** The user object Supabase returns with a generated link. */
export function goTrueUser(overrides: Partial<User> = {}): User {
  return {
    id: NEW_USER_ID,
    aud: "authenticated",
    email: SIGNUP_CANARY.email,
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    created_at: "2026-12-13T09:00:00Z",
    ...overrides,
  };
}

export function generatedLink(
  code: string = SIGNUP_CANARY.code,
  user: User = goTrueUser(),
  verificationType = "signup",
) {
  return {
    data: {
      properties: {
        action_link: `https://example.test/auth/v1/verify?token=hashed-${code}`,
        email_otp: code,
        hashed_token: `hashed-${code}`,
        redirect_to: "https://example.test",
        verification_type: verificationType,
      },
      user,
    },
    error: null,
  };
}

/** What `generateLink` resolves to when Supabase refuses it. */
export function linkFailure(error: unknown) {
  return { data: { properties: null, user: null }, error };
}

/** What `updateUserById` resolves to: the user, or a refusal. */
export function userUpdated(user: User = goTrueUser()) {
  return { data: { user }, error: null };
}

export function userUpdateFailure(error: unknown) {
  return { data: { user: null }, error };
}

export interface FakeAdmin {
  readonly adminClient: { readonly admin: object };
  readonly generateLink: Mock<(params: unknown) => Promise<unknown>>;
  readonly updateUserById: Mock<
    (id: string, attributes: unknown) => Promise<unknown>
  >;
}

/**
 * A stand-in for `SupabaseAdminClient` that exposes ONLY the two admin calls the
 * sign-up service may make. Touching any other member (createUser,
 * inviteUserByEmail, listUsers, deleteUser, …) throws, so a service that
 * reaches for another admin capability fails loudly.
 */
export function createFakeAdmin(): FakeAdmin {
  const generateLink = vi.fn<(params: unknown) => Promise<unknown>>();
  const updateUserById =
    vi.fn<(id: string, attributes: unknown) => Promise<unknown>>();
  const known: Record<string, unknown> = { generateLink, updateUserById };

  const admin = new Proxy(known, {
    get(target, property) {
      if (typeof property === "string" && property in target) {
        return target[property];
      }

      throw new Error(
        `The sign-up service must not use admin.${String(property)}`,
      );
    },
  });

  return { adminClient: { admin }, generateLink, updateUserById };
}

export interface FakeEmailSender extends EmailSender {
  readonly send: Mock<(message: EmailMessage) => Promise<void>>;
  /** Every message handed over, in order. */
  readonly sent: EmailMessage[];
}

export function createFakeEmailSender(): FakeEmailSender {
  const sent: EmailMessage[] = [];
  const send = vi.fn((message: EmailMessage): Promise<void> => {
    sent.push(message);
    return Promise.resolve();
  });

  return { send, sent };
}
