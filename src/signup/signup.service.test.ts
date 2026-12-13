import { Logger } from "@nestjs/common";
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthUnknownError,
  AuthWeakPasswordError,
} from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthRateLimitedError,
  AuthServiceUnavailableError,
  SignupRejectedError,
} from "../domain/errors";
import { EmailDeliveryError } from "../email/email-sender";
import { VERIFICATION_EMAIL_SUBJECT } from "../email/verification-email";
import { SignupService } from "./signup.service";
import type { SupabaseAdminClient } from "./supabase-admin-client";
import {
  createFakeAdmin,
  createFakeEmailSender,
  generatedLink,
  goTrueUser,
  linkFailure,
  NEW_USER_ID,
  SIGNUP_CANARY,
  userUpdateFailure,
  userUpdated,
} from "./testing/fake-supabase-admin";

const input = {
  email: SIGNUP_CANARY.email,
  password: SIGNUP_CANARY.password,
};

const emailExists = new AuthApiError(
  "A user with this email address has already been registered",
  422,
  "email_exists",
);
const userNotFound = new AuthApiError(
  "User with this email not found",
  404,
  "user_not_found",
);

function setup(ttlMinutes = 60) {
  const fake = createFakeAdmin();
  const sender = createFakeEmailSender();
  const service = new SignupService(
    fake.adminClient as unknown as SupabaseAdminClient,
    sender,
    {
      apiKey: "unused",
      from: "Cadence <no-reply@example.test>",
      signupCodeTtlMinutes: ttlMinutes,
    },
  );

  return { fake, sender, service };
}

/** Upstream outcomes that mean "the identity provider is the problem". */
const outages: [string, unknown][] = [
  ["500", new AuthApiError("boom", 500, "unexpected_failure")],
  ["502 gateway", new AuthRetryableFetchError("bad gateway", 502)],
  ["unreachable", new AuthRetryableFetchError("fetch failed", 0)],
  ["unknown auth error", new AuthUnknownError("???", new Error("x"))],
  ["a plain error", new Error("boom")],
  // The service-role key being refused is OUR misconfiguration, not the
  // caller's doing: it must read as an outage, never as a 401 or a 400.
  ["401 bad_jwt", new AuthApiError("invalid JWT", 401, "bad_jwt")],
  ["403 not_admin", new AuthApiError("not admin", 403, "not_admin")],
  ["401 with no code", new AuthApiError("Invalid API key", 401, undefined)],
  ["an unexpected 422", new AuthApiError("odd", 422, "something_else")],
];

describe("SignupService", () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((...args) => {
      logged.push(args.map(String).join(" "));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("signup", () => {
    it("creates the account, sets the password, THEN generates the code and emails that one", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink
        .mockResolvedValueOnce(generatedLink("111111")) // dies with the password change
        .mockResolvedValueOnce(generatedLink("222222"));
      fake.updateUserById.mockResolvedValue(userUpdated());

      await expect(service.signup(input)).resolves.toBeUndefined();

      const signupLink = {
        type: "signup",
        email: SIGNUP_CANARY.email,
        password: SIGNUP_CANARY.password,
      };
      expect(fake.generateLink.mock.calls).toEqual([
        [signupLink],
        [signupLink],
      ]);
      expect(fake.updateUserById).toHaveBeenCalledExactlyOnceWith(NEW_USER_ID, {
        password: SIGNUP_CANARY.password,
      });
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]).toMatchObject({
        to: SIGNUP_CANARY.email,
        subject: VERIFICATION_EMAIL_SUBJECT,
      });
      // The code emailed is the LAST one issued, never the first.
      expect(sender.sent[0]?.text).toContain("222222");
      expect(sender.sent[0]?.html).toContain("222222");
      expect(sender.sent[0]?.text).not.toContain("111111");
    });

    it("tells the user how long the code lasts, from configuration", async () => {
      const { fake, sender, service } = setup(15);
      fake.generateLink.mockResolvedValue(generatedLink());
      fake.updateUserById.mockResolvedValue(userUpdated());

      await service.signup(input);

      expect(sender.sent[0]?.text).toContain("15 minutes");
    });

    it("sends nothing and changes nothing for an account that is already confirmed", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(linkFailure(emailExists));

      await expect(service.signup(input)).resolves.toBeUndefined();

      expect(fake.updateUserById).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
      expect(logged).toEqual([]);
    });

    it("sets the submitted password on an existing UNCONFIRMED account too, then emails the new code", async () => {
      // Supabase answers exactly as for a new account (a fresh code) but keeps
      // the old password; the service must not leave it in place.
      const { fake, sender, service } = setup();
      const preExisting = goTrueUser({ created_at: "2026-12-01T09:00:00Z" });
      fake.generateLink
        .mockResolvedValueOnce(generatedLink("135790", preExisting))
        .mockResolvedValueOnce(generatedLink("246810", preExisting));
      fake.updateUserById.mockResolvedValue(userUpdated(preExisting));

      await service.signup(input);

      expect(fake.updateUserById).toHaveBeenCalledExactlyOnceWith(NEW_USER_ID, {
        password: SIGNUP_CANARY.password,
      });
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.text).toContain("246810");
      expect(sender.sent[0]?.text).not.toContain("135790");
    });

    it("sets the password before the emailed code is generated, and emails last", async () => {
      // Setting a password clears every code the account holds, so a code
      // generated before it would be dead on arrival.
      const { fake, sender, service } = setup();
      const order: string[] = [];
      fake.generateLink.mockImplementation(() => {
        order.push("code");
        return Promise.resolve(generatedLink());
      });
      fake.updateUserById.mockImplementation(() => {
        order.push("password");
        return Promise.resolve(userUpdated());
      });
      sender.send.mockImplementation(() => {
        order.push("email");
        return Promise.resolve();
      });

      await service.signup(input);

      expect(order).toEqual(["code", "password", "code", "email"]);
    });

    it("puts no link in the email, and never one that points at Supabase", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(generatedLink());
      fake.updateUserById.mockResolvedValue(userUpdated());

      await service.signup(input);

      const message = sender.sent[0];
      expect(`${message?.text}${message?.html}`).not.toMatch(
        /https?:|supabase|action_link|hashed/i,
      );
    });

    it("uses only generateLink and updateUserById of the admin API", async () => {
      // The fake throws for any other admin member, so reaching this line means
      // nothing else (createUser, inviteUserByEmail, listUsers, …) was touched.
      const { fake, service } = setup();
      fake.generateLink.mockResolvedValue(generatedLink());
      fake.updateUserById.mockResolvedValue(userUpdated());

      await expect(service.signup(input)).resolves.toBeUndefined();
    });

    it("reports a password Supabase's policy refuses as a rejected sign-up", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(
        linkFailure(new AuthWeakPasswordError("weak", 422, ["length"])),
      );

      await expect(service.signup(input)).rejects.toEqual(
        new SignupRejectedError("weak_password"),
      );
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("reports a weak password found while setting it as a rejected sign-up", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(generatedLink());
      fake.updateUserById.mockResolvedValue(
        userUpdateFailure(new AuthWeakPasswordError("weak", 422, ["length"])),
      );

      await expect(service.signup(input)).rejects.toEqual(
        new SignupRejectedError("weak_password"),
      );
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("reports an address Supabase refuses as a rejected sign-up", async () => {
      const { fake, service } = setup();
      fake.generateLink.mockResolvedValue(
        linkFailure(new AuthApiError("invalid", 400, "email_address_invalid")),
      );

      await expect(service.signup(input)).rejects.toEqual(
        new SignupRejectedError("invalid_email"),
      );
    });

    it("passes on Supabase's own rate limit", async () => {
      const { fake, service } = setup();
      fake.generateLink.mockResolvedValue(
        linkFailure(new AuthApiError("slow", 429, "over_request_rate_limit")),
      );

      await expect(service.signup(input)).rejects.toBeInstanceOf(
        AuthRateLimitedError,
      );
    });

    it.each(outages)(
      "reports %s while creating the account as unavailable, with no email sent",
      async (_label, error) => {
        const { fake, sender, service } = setup();
        fake.generateLink.mockResolvedValue(linkFailure(error));

        await expect(service.signup(input)).rejects.toBeInstanceOf(
          AuthServiceUnavailableError,
        );
        expect(fake.updateUserById).not.toHaveBeenCalled();
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it.each(outages)(
      "reports %s while setting the password as unavailable, with no email sent",
      async (_label, error) => {
        const { fake, sender, service } = setup();
        fake.generateLink.mockResolvedValue(generatedLink());
        fake.updateUserById.mockResolvedValue(userUpdateFailure(error));

        await expect(service.signup(input)).rejects.toBeInstanceOf(
          AuthServiceUnavailableError,
        );
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it.each(outages)(
      "reports %s while generating the final code as unavailable, with no email sent",
      async (_label, error) => {
        const { fake, sender, service } = setup();
        fake.generateLink
          .mockResolvedValueOnce(generatedLink())
          .mockResolvedValueOnce(linkFailure(error));
        fake.updateUserById.mockResolvedValue(userUpdated());

        await expect(service.signup(input)).rejects.toBeInstanceOf(
          AuthServiceUnavailableError,
        );
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it("stays silent when the account was confirmed while its password was being set", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink
        .mockResolvedValueOnce(generatedLink())
        .mockResolvedValueOnce(linkFailure(emailExists));
      fake.updateUserById.mockResolvedValue(userUpdated());

      await expect(service.signup(input)).resolves.toBeUndefined();
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("treats a call that throws as unavailable", async () => {
      const { fake, service } = setup();
      fake.generateLink.mockRejectedValue(new TypeError("fetch failed"));

      await expect(service.signup(input)).rejects.toBeInstanceOf(
        AuthServiceUnavailableError,
      );
    });

    it("reports an email provider failure as unavailable", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(generatedLink());
      fake.updateUserById.mockResolvedValue(userUpdated());
      sender.send.mockRejectedValue(new EmailDeliveryError(503));

      await expect(service.signup(input)).rejects.toBeInstanceOf(
        AuthServiceUnavailableError,
      );
      expect(logged).toEqual([
        "Sign-up signup email failed (EmailDeliveryError, status=503)",
      ]);
    });

    it("reports any error thrown by the email sender as unavailable", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(generatedLink());
      fake.updateUserById.mockResolvedValue(userUpdated());
      sender.send.mockRejectedValue(new Error(SIGNUP_CANARY.email));

      await expect(service.signup(input)).rejects.toBeInstanceOf(
        AuthServiceUnavailableError,
      );
      expect(logged.join("\n")).not.toContain(SIGNUP_CANARY.email);
    });

    it.each(["", "abc123", "12345", "12345678901", "<b>1</b>23456"])(
      "refuses to email a code of the wrong shape (%j)",
      async (code) => {
        const { fake, sender, service } = setup();
        fake.generateLink.mockResolvedValue(generatedLink(code));
        fake.updateUserById.mockResolvedValue(userUpdated());

        await expect(service.signup(input)).rejects.toBeInstanceOf(
          AuthServiceUnavailableError,
        );
        expect(sender.send).not.toHaveBeenCalled();
        expect(logged.join("\n")).not.toContain(code || "\u0000");
      },
    );
  });

  describe("resend", () => {
    const unconfirmedProbe = generatedLink(
      SIGNUP_CANARY.probeCode,
      goTrueUser(),
      "recovery",
    );

    it("emails a new code to an unconfirmed account, leaving its password alone", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink
        .mockResolvedValueOnce(unconfirmedProbe)
        .mockResolvedValueOnce(generatedLink());

      await expect(
        service.resend({ email: SIGNUP_CANARY.email }),
      ).resolves.toBeUndefined();

      expect(fake.generateLink).toHaveBeenNthCalledWith(1, {
        type: "recovery",
        email: SIGNUP_CANARY.email,
      });
      expect(fake.generateLink).toHaveBeenNthCalledWith(2, {
        type: "signup",
        email: SIGNUP_CANARY.email,
        password: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/) as string,
      });
      // The password is never set on this path.
      expect(fake.updateUserById).not.toHaveBeenCalled();
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.text).toContain(SIGNUP_CANARY.code);
    });

    it("never emails the probe's code, and never reuses the stand-in password", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(unconfirmedProbe);
      fake.generateLink
        .mockResolvedValueOnce(unconfirmedProbe)
        .mockResolvedValueOnce(generatedLink());
      await service.resend({ email: SIGNUP_CANARY.email });

      fake.generateLink
        .mockResolvedValueOnce(unconfirmedProbe)
        .mockResolvedValueOnce(generatedLink());
      await service.resend({ email: SIGNUP_CANARY.email });

      const everything = sender.sent
        .map((message) => `${message.text}${message.html}`)
        .join("\n");
      expect(everything).not.toContain(SIGNUP_CANARY.probeCode);

      const passwords = fake.generateLink.mock.calls
        .map(([params]) => params as { type: string; password?: string })
        .filter((params) => params.type === "signup")
        .map((params) => params.password);
      expect(new Set(passwords).size).toBe(2);
    });

    it("does nothing for an address with no account, and creates nothing", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(linkFailure(userNotFound));

      await expect(
        service.resend({ email: SIGNUP_CANARY.email }),
      ).resolves.toBeUndefined();

      // Only the probe ran: a sign-up link would have created the account.
      expect(fake.generateLink).toHaveBeenCalledExactlyOnceWith({
        type: "recovery",
        email: SIGNUP_CANARY.email,
      });
      expect(sender.send).not.toHaveBeenCalled();
      expect(logged).toEqual([]);
    });

    it.each([
      ["email_confirmed_at", { email_confirmed_at: "2026-12-01T09:00:00Z" }],
      ["confirmed_at", { confirmed_at: "2026-12-01T09:00:00Z" }],
    ])(
      "does nothing for an account that is already confirmed (%s)",
      async (_label, confirmation) => {
        const { fake, sender, service } = setup();
        fake.generateLink.mockResolvedValue(
          generatedLink(
            SIGNUP_CANARY.probeCode,
            goTrueUser(confirmation),
            "recovery",
          ),
        );

        await service.resend({ email: SIGNUP_CANARY.email });

        expect(fake.generateLink).toHaveBeenCalledTimes(1);
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it("stays silent when the account was confirmed between the probe and the link", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink
        .mockResolvedValueOnce(unconfirmedProbe)
        .mockResolvedValueOnce(linkFailure(emailExists));

      await expect(
        service.resend({ email: SIGNUP_CANARY.email }),
      ).resolves.toBeUndefined();
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("does not read an unexpected 404 as 'no such account'", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink.mockResolvedValue(
        linkFailure(new AuthApiError("not found", 404, undefined)),
      );

      await expect(
        service.resend({ email: SIGNUP_CANARY.email }),
      ).rejects.toBeInstanceOf(AuthServiceUnavailableError);
      expect(sender.send).not.toHaveBeenCalled();
    });

    it.each(outages)(
      "reports %s during the probe as unavailable",
      async (_label, error) => {
        const { fake, sender, service } = setup();
        fake.generateLink.mockResolvedValue(linkFailure(error));

        await expect(
          service.resend({ email: SIGNUP_CANARY.email }),
        ).rejects.toBeInstanceOf(AuthServiceUnavailableError);
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it.each(outages)(
      "reports %s while regenerating the code as unavailable",
      async (_label, error) => {
        const { fake, sender, service } = setup();
        fake.generateLink
          .mockResolvedValueOnce(unconfirmedProbe)
          .mockResolvedValueOnce(linkFailure(error));

        await expect(
          service.resend({ email: SIGNUP_CANARY.email }),
        ).rejects.toBeInstanceOf(AuthServiceUnavailableError);
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it("passes on Supabase's own rate limit", async () => {
      const { fake, service } = setup();
      fake.generateLink.mockResolvedValue(
        linkFailure(new AuthApiError("slow", 429, "over_request_rate_limit")),
      );

      await expect(
        service.resend({ email: SIGNUP_CANARY.email }),
      ).rejects.toBeInstanceOf(AuthRateLimitedError);
    });

    it("reports an email provider failure as unavailable", async () => {
      const { fake, sender, service } = setup();
      fake.generateLink
        .mockResolvedValueOnce(unconfirmedProbe)
        .mockResolvedValueOnce(generatedLink());
      sender.send.mockRejectedValue(new EmailDeliveryError());

      await expect(
        service.resend({ email: SIGNUP_CANARY.email }),
      ).rejects.toBeInstanceOf(AuthServiceUnavailableError);
      expect(logged).toEqual([
        "Sign-up resend email failed (EmailDeliveryError, status=none)",
      ]);
    });
  });

  describe("logging", () => {
    const everything = (): string => logged.join("\n");

    it("logs an outage from a fixed vocabulary: operation, class, status and code", async () => {
      const { fake, service } = setup();
      fake.generateLink.mockResolvedValue(
        linkFailure(new AuthApiError("boom", 500, "unexpected_failure")),
      );

      await service.signup(input).catch(() => undefined);

      expect(logged).toEqual([
        "Supabase Auth admin signup failed (AuthApiError, status=500, code=unexpected_failure)",
      ]);
    });

    it("never logs an email, a password, a code or the service-role key, even when the upstream error echoes them", async () => {
      const { fake, sender, service } = setup();
      const echo = Object.values(SIGNUP_CANARY).join(" ");

      for (const error of [
        new AuthApiError(echo, 500, "unexpected_failure"),
        new AuthRetryableFetchError(echo, 0),
        new AuthApiError(echo, 401, "bad_jwt"),
        new AuthApiError(echo, 422, "something_else"),
      ]) {
        fake.generateLink.mockResolvedValue(linkFailure(error));
        await service.signup(input).catch(() => undefined);
        await service
          .resend({ email: SIGNUP_CANARY.email })
          .catch(() => undefined);
      }

      fake.generateLink.mockRejectedValue(new Error(echo));
      await service.signup(input).catch(() => undefined);

      fake.generateLink.mockResolvedValue(generatedLink());
      fake.updateUserById.mockResolvedValue(
        userUpdateFailure(new AuthApiError(echo, 500, "unexpected_failure")),
      );
      await service.signup(input).catch(() => undefined);

      fake.updateUserById.mockResolvedValue(userUpdated());
      sender.send.mockRejectedValue(new Error(echo));
      await service.signup(input).catch(() => undefined);

      expect(logged.length).toBeGreaterThan(0);
      for (const secret of Object.values(SIGNUP_CANARY)) {
        expect(everything()).not.toContain(secret);
      }
    });

    it("does not log at all for the answers that are simply 'nothing to do'", async () => {
      const { fake, service } = setup();

      fake.generateLink.mockResolvedValue(linkFailure(emailExists));
      await service.signup(input);

      fake.generateLink.mockResolvedValue(linkFailure(userNotFound));
      await service.resend({ email: SIGNUP_CANARY.email });

      expect(logged).toEqual([]);
    });
  });
});
