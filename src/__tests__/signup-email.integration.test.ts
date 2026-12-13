import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { configureApplication } from "../app.bootstrap";
import { buildEmailConfiguration } from "../config/email.config";
import { authSessionResponseSchema } from "../dtos/auth";
import {
  EMAIL_SENDER,
  type EmailMessage,
  type EmailSender,
} from "../email/email-sender";
import { ResendEmailSender } from "../email/resend-email-sender";
import { SignupModule } from "../signup/signup.module";
import { SupabaseAdminClient } from "../signup/supabase-admin-client";
import { hasLiveEmailTestEnvironment } from "./auth-test-environment";

/*
 * Sends ONE REAL verification email through Resend, via the production adapter,
 * to AUTH_TEST_INBOX. Skipped unless RESEND_API_KEY, EMAIL_FROM and
 * AUTH_TEST_INBOX are all set (and real), so it never sends by accident.
 *
 * The throwaway Supabase user is created at the EXACT AUTH_TEST_INBOX address,
 * not a `+tag` variant of it: while Resend has no verified domain (a sender on
 * `resend.dev`) it only delivers to the account owner's own address and answers
 * 403 for anything else, a `+tag` address included. Using the real address means
 * the test must never touch an account that already exists there, so:
 *   - it refuses to run (and touches nothing) if the address already has a
 *     Supabase account;
 *   - it deletes only the account created during its own run, and proves it gone.
 *
 * The code is read from the message handed to the adapter so the flow can finish
 * without opening the inbox. It is never printed.
 */

const CODE_IN_EMAIL = /verification code is (\d{6,10})\./;

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

describe.skipIf(!hasLiveEmailTestEnvironment())(
  "Sign-up email through Resend (sends one real email)",
  () => {
    let app: INestApplication;
    let admin: SupabaseAdminClient["admin"];
    const delivered: EmailMessage[] = [];
    const address = (process.env["AUTH_TEST_INBOX"] ?? "").trim();
    /** True once the pre-check proved the address free: only then may it be deleted. */
    let owned = false;

    /** The production adapter, which also keeps what it was asked to send. */
    function recordingSender(): EmailSender {
      const real = new ResendEmailSender(
        buildEmailConfiguration({
          EMAIL_FROM: process.env["EMAIL_FROM"],
          RESEND_API_KEY: process.env["RESEND_API_KEY"],
          SIGNUP_CODE_TTL_MINUTES: process.env["SIGNUP_CODE_TTL_MINUTES"],
        }),
      );

      return {
        send: async (message) => {
          await real.send(message);
          delivered.push(message);
        },
      };
    }

    /** What Supabase says about the address, without creating anything. */
    async function lookUp() {
      const { data, error } = await admin.generateLink({
        type: "recovery",
        email: address,
      });

      return { user: data.user, error };
    }

    async function remove(): Promise<void> {
      if (!owned) return;

      const { user } = await lookUp();

      if (user !== null) await admin.deleteUser(user.id);
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(EMAIL_SENDER)
        .useValue(recordingSender())
        .compile();

      app = moduleRef.createNestApplication();
      await configureApplication(app as NestExpressApplication);
      admin = app
        .select(SignupModule)
        .get(SupabaseAdminClient, { strict: true }).admin;

      const { user, error } = await lookUp();

      if (user !== null || error?.code !== "user_not_found") {
        throw new Error(
          "AUTH_TEST_INBOX already has a Supabase account (or Supabase could not be asked): refusing to touch it",
        );
      }

      owned = true;
    }, 60_000);

    afterAll(async () => {
      await remove().catch(() => undefined);
      await app.close();
    }, 60_000);

    it("delivers the verification email through Resend, and its code verifies the account", async () => {
      const password = `${randomUUID()}Aa1!`;

      // A 202 here means Resend accepted the message: a refusal would be a 503.
      await request(httpServer(app))
        .post("/auth/signup")
        .send({ email: address, password })
        .expect(202, { status: "verification_sent" });

      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.to).toBe(address);
      const code = CODE_IN_EMAIL.exec(delivered[0]?.text ?? "")?.[1];
      expect(code, "the email carries a code").toBeDefined();

      const response = await request(httpServer(app))
        .post("/auth/verify")
        .send({ email: address, code })
        .expect(200);

      authSessionResponseSchema.parse(response.body);

      // Said only once Resend really accepted the message.
      console.info(
        "Resend accepted a real verification email for AUTH_TEST_INBOX. Please check that inbox: the subject is 'Your Cadence verification code'. The code is not printed here.",
      );
    }, 60_000);

    it("deletes the throwaway user and proves it is gone", async () => {
      await remove();

      const { user, error } = await lookUp();

      expect(user).toBeNull();
      expect(error?.code).toBe("user_not_found");
    }, 60_000);
  },
);
