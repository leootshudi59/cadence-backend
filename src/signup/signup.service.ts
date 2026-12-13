import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { type ConfigType } from "@nestjs/config";
import { isAuthError, type User } from "@supabase/supabase-js";
import { describeUpstreamFailure } from "../auth/upstream-failure";
import { emailConfig } from "../config/email.config";
import { EMAIL_CODE_PATTERN } from "../constants/auth.constants";
import {
  AuthRateLimitedError,
  AuthServiceUnavailableError,
  SignupRejectedError,
} from "../domain/errors";
import type { ResendBody, SignupBody } from "../dtos/auth";
import {
  EMAIL_SENDER,
  EmailDeliveryError,
  type EmailSender,
} from "../email/email-sender";
import { buildVerificationEmail } from "../email/verification-email";
import { SupabaseAdminClient } from "./supabase-admin-client";

type SignupOperation = "signup" | "resend";

/** Whether Supabase says the email is confirmed (either field may carry it). */
function isConfirmed(user: User): boolean {
  return [user.email_confirmed_at, user.confirmed_at].some(
    (confirmedAt) => typeof confirmedAt === "string" && confirmedAt.length > 0,
  );
}

function hasCode(error: unknown, code: string): boolean {
  return isAuthError(error) && error.code === code;
}

/**
 * Creates accounts and emails their first verification code. The ONLY class
 * allowed to use the Supabase service-role key (through `SupabaseAdminClient`).
 *
 * Nothing here ever sends an email through Supabase: `generateLink` only
 * produces a one-time code, and this service emails it itself. The code is
 * handed straight to the email sender and is never stored, logged or returned.
 *
 * Every call answers the same way whatever the account's state, so the HTTP
 * response never says whether an address already has an account; only what is
 * emailed differs, and only the address's owner sees that.
 *
 * Logging is limited to the operation, an error class, an HTTP status and an
 * upstream error code. It NEVER includes an email, a password, a code, a token
 * or an upstream message, any of which can echo them.
 */
@Injectable()
export class SignupService {
  private readonly logger = new Logger(SignupService.name);

  constructor(
    private readonly adminClient: SupabaseAdminClient,
    @Inject(EMAIL_SENDER) private readonly emailSender: EmailSender,
    @Inject(emailConfig.KEY)
    private readonly email: ConfigType<typeof emailConfig>,
  ) {}

  /**
   * Starts a sign-up: creates the account unconfirmed and emails a code.
   *
   * - New address: the account is created with this password and a code is sent.
   * - Existing UNCONFIRMED account: Supabase's `generateLink` would keep the old
   *   password and only replace the code, which would let someone pre-register an
   *   address with a password of their own. So the submitted password is set as
   *   well and a new code is sent: the last sign-up attempt wins, and only the
   *   address's owner, who holds the code, can finish it.
   * - Existing CONFIRMED account: nothing is changed or sent.
   *
   * The password is set BEFORE the code that gets emailed is generated, never
   * after: Supabase clears every one-time code an account holds whenever its
   * password changes, so a code generated first would be dead on arrival. That
   * makes three admin calls (create or find the account, set the password,
   * generate the code), the last two skipped for a confirmed account.
   *
   * @throws SignupRejectedError When Supabase's policy refuses the password or
   *   the address, independently of whether an account exists.
   * @throws AuthRateLimitedError When Supabase itself is rate-limiting.
   * @throws AuthServiceUnavailableError When Supabase or the email provider
   *   cannot be reached or answers unusably.
   */
  async signup(input: SignupBody): Promise<void> {
    const { admin } = this.adminClient;
    const link = (): ReturnType<typeof admin.generateLink> =>
      admin.generateLink({
        type: "signup",
        email: input.email,
        password: input.password,
      });

    // 1. Create the account, or find the unconfirmed one already there.
    const account = await this.call("signup", link);

    if (account.error !== null) {
      // A confirmed account: answer exactly as for a new one, send nothing.
      if (hasCode(account.error, "email_exists")) return;

      throw this.translate("signup", account.error);
    }

    // 2. Make the submitted password the account's password. Redundant for an
    //    account created a moment ago, decisive for a pre-existing one.
    const updated = await this.call("signup", () =>
      admin.updateUserById(account.data.user.id, { password: input.password }),
    );

    if (updated.error !== null) throw this.translate("signup", updated.error);

    // 3. Only now generate the code that is emailed: the password change above
    //    cleared the one from step 1.
    const code = await this.call("signup", link);

    if (code.error !== null) {
      if (hasCode(code.error, "email_exists")) return;

      throw this.translate("signup", code.error);
    }

    await this.sendCode("signup", input.email, code.data.properties.email_otp);
  }

  /**
   * Emails a fresh code to an existing UNCONFIRMED account, leaving its password
   * alone. For an unknown address or a confirmed account nothing happens.
   *
   * Supabase's admin API has no lookup by email, and `generateLink` for a
   * sign-up would CREATE an account for an unknown address. So a recovery link
   * is generated first only as a probe: it answers "no such user" without
   * creating anything and reports whether the email is confirmed. Its code is
   * discarded, never emailed.
   *
   * @throws AuthRateLimitedError When Supabase itself is rate-limiting.
   * @throws AuthServiceUnavailableError When Supabase or the email provider
   *   cannot be reached or answers unusably.
   */
  async resend(input: ResendBody): Promise<void> {
    const { admin } = this.adminClient;

    const probe = await this.call("resend", () =>
      admin.generateLink({ type: "recovery", email: input.email }),
    );

    if (probe.error !== null) {
      if (hasCode(probe.error, "user_not_found")) return;

      throw this.translate("resend", probe.error);
    }

    if (isConfirmed(probe.data.user)) return;

    // The account exists and is unconfirmed, so Supabase only regenerates its
    // code and ignores this password; it is required by the types and unused.
    const link = await this.call("resend", () =>
      admin.generateLink({
        type: "signup",
        email: input.email,
        password: randomBytes(32).toString("base64url"),
      }),
    );

    if (link.error !== null) {
      if (hasCode(link.error, "email_exists")) return;

      throw this.translate("resend", link.error);
    }

    await this.sendCode("resend", input.email, link.data.properties.email_otp);
  }

  private async sendCode(
    operation: SignupOperation,
    to: string,
    code: string,
  ): Promise<void> {
    if (!EMAIL_CODE_PATTERN.test(code)) {
      this.logger.error(`Sign-up ${operation} failed (unusable code)`);
      throw new AuthServiceUnavailableError();
    }

    try {
      await this.emailSender.send(
        buildVerificationEmail({
          to,
          code,
          expiresInMinutes: this.email.signupCodeTtlMinutes,
        }),
      );
    } catch (error) {
      const name = error instanceof Error ? error.name : "UnknownError";
      const status =
        error instanceof EmailDeliveryError && error.status !== undefined
          ? String(error.status)
          : "none";

      this.logger.error(
        `Sign-up ${operation} email failed (${name}, status=${status})`,
      );
      throw new AuthServiceUnavailableError();
    }
  }

  /** Runs one Supabase call; anything it throws counts as "unreachable". */
  private async call<T extends { readonly error: unknown }>(
    operation: SignupOperation,
    action: () => PromiseLike<T>,
  ): Promise<T> {
    try {
      return await action();
    } catch (error) {
      this.logUnavailable(operation, error);
      throw new AuthServiceUnavailableError();
    }
  }

  /**
   * Maps an admin API error. Only two refusals are the caller's doing and are
   * reported as such; everything else (a rejected service-role key, a 4xx this
   * code did not expect, a 5xx) is OUR failure and is a 503, never a 401.
   */
  private translate(operation: SignupOperation, error: unknown): Error {
    if (isAuthError(error)) {
      if (error.status === 429) return new AuthRateLimitedError();
      if (error.code === "weak_password") {
        return new SignupRejectedError("weak_password");
      }
      if (error.code === "email_address_invalid") {
        return new SignupRejectedError("invalid_email");
      }
    }

    this.logUnavailable(operation, error);
    return new AuthServiceUnavailableError();
  }

  private logUnavailable(operation: SignupOperation, error: unknown): void {
    this.logger.error(
      `Supabase Auth admin ${operation} failed ${describeUpstreamFailure(error)}`,
    );
  }
}
