import "reflect-metadata";
import { randomBytes, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { configureApplication } from "../app.bootstrap";
import { authSessionResponseSchema } from "../dtos/auth";
import { EMAIL_SENDER } from "../email/email-sender";
import { SignupModule } from "../signup/signup.module";
import { SupabaseAdminClient } from "../signup/supabase-admin-client";
import { createFakeEmailSender } from "../signup/testing/fake-supabase-admin";
import { hasSignupTestEnvironment } from "./auth-test-environment";

/*
 * Hosted proof of sign-up against the real Supabase project, with the real JWT
 * verifier and the real admin API. Only the email is faked: a sender that keeps
 * the message in memory, so NOTHING is emailed and the code is read from it.
 *
 * It creates two throwaway users on addresses derived from the dev account's
 * (`name+cadence-signup-<random>@domain`: Supabase refuses domains it cannot
 * deliver to, so the domain must be a real one) and deletes both at the end,
 * proving they are gone. Only addresses carrying that tag are ever deleted.
 * Passwords, codes and tokens are never printed or put in an assertion message.
 *
 * Calls per route stay inside the API's own limits (sign-up 5/hour, resend
 * 3/hour, verify 10/15 min, login 5/min per IP): 4 sign-ups, 3 resends, 6
 * verifications and 5 logins.
 */

const TAG = "+cadence-signup-";
const CODE_IN_EMAIL = /verification code is (\d{6,10})\./;

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

function requireEnv(name: "AUTH_TEST_EMAIL"): string {
  const value = process.env[name];

  if (value === undefined || value.length === 0) {
    throw new Error(`${name} must be configured`);
  }

  return value;
}

/** A fresh address on the dev account's domain, tagged so it can be recognised. */
function throwawayAddress(): string {
  const dev = requireEnv("AUTH_TEST_EMAIL");
  const at = dev.lastIndexOf("@");
  const local = dev.slice(0, at).split("+")[0] as string;

  return `${local}${TAG}${randomUUID().slice(0, 8)}@${dev.slice(at + 1)}`;
}

function throwawayPassword(): string {
  return `${randomBytes(18).toString("base64url")}Aa1!`;
}

describe.skipIf(!hasSignupTestEnvironment())(
  "Nest hosted sign-up against Supabase Auth",
  () => {
    let app: INestApplication;
    let admin: SupabaseAdminClient["admin"];
    const sender = createFakeEmailSender();

    const addressA = throwawayAddress();
    const passwordA = throwawayPassword();
    const otherPasswordA = throwawayPassword();
    const addressB = throwawayAddress();
    const attackerPasswordB = throwawayPassword();
    const passwordB = throwawayPassword();
    const unknownAddress = throwawayAddress();

    const post = (path: string): request.Test =>
      request(httpServer(app)).post(path);

    /** The code in the most recent email, which must have gone to `to`. */
    function emailedCode(to: string): string {
      const message = sender.sent.at(-1);

      expect(message?.to).toBe(to);
      const code = CODE_IN_EMAIL.exec(message?.text ?? "")?.[1];

      expect(code, "the email carries a code").toBeDefined();

      return code as string;
    }

    /** What Supabase says about an address, without creating anything. */
    async function lookUp(address: string) {
      const { data, error } = await admin.generateLink({
        type: "recovery",
        email: address,
      });

      return { user: data.user, error };
    }

    async function remove(address: string): Promise<void> {
      // Never delete anything that is not one of this suite's throwaways.
      if (!address.includes(TAG)) return;

      const { user } = await lookUp(address);

      if (user !== null) await admin.deleteUser(user.id);
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(EMAIL_SENDER)
        .useValue(sender)
        .compile();

      app = moduleRef.createNestApplication();
      await configureApplication(app as NestExpressApplication);
      admin = app
        .select(SignupModule)
        .get(SupabaseAdminClient, { strict: true }).admin;
    }, 60_000);

    afterAll(async () => {
      // A safety net for a failed run: the last test normally does this.
      for (const address of [addressA, addressB, unknownAddress]) {
        await remove(address).catch(() => undefined);
      }
      await app.close();
    }, 60_000);

    it("signs a new address up: the account exists unconfirmed and a code is emailed", async () => {
      const response = await post("/auth/signup")
        .send({ email: addressA, password: passwordA })
        .expect(202);

      expect(response.body).toEqual({ status: "verification_sent" });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(sender.sent).toHaveLength(1);
      // The digits come from the project's "Email OTP length" setting (6 to 10;
      // this project issues 8). The API accepts that whole range so changing the
      // setting cannot lock everyone out. The code itself is never printed.
      emailedCode(addressA);

      const { user } = await lookUp(addressA);

      expect(user?.email_confirmed_at).toBeUndefined();
      expect(user?.confirmed_at).toBeUndefined();
    }, 60_000);

    it("cannot be logged into before the code is entered", async () => {
      await post("/auth/login")
        .send({ email: addressA, password: passwordA })
        .expect(401, { error: "Unauthorized" });
    }, 60_000);

    it("resends a NEW code, which kills the first one", async () => {
      const first = emailedCode(addressA);

      await post("/auth/signup/resend")
        .send({ email: addressA })
        .expect(202, { status: "verification_sent" });

      expect(sender.sent).toHaveLength(2);
      expect(emailedCode(addressA)).not.toBe(first);

      await post("/auth/verify")
        .send({ email: addressA, code: first })
        .expect(401, { error: "Unauthorized" });
    }, 60_000);

    it("verifies with the emailed code and returns a session the API accepts", async () => {
      const response = await post("/auth/verify")
        .send({ email: addressA, code: emailedCode(addressA) })
        .expect(200);

      const session = authSessionResponseSchema.parse(response.body);

      expect(response.headers["cache-control"]).toBe("no-store");
      expect(session.user.email.toLowerCase()).toBe(addressA.toLowerCase());

      // The existing guard verifies this Supabase JWT, unchanged.
      const protectedRead = await request(httpServer(app))
        .get("/trips")
        .set("Authorization", `Bearer ${session.accessToken}`);

      expect(protectedRead.status).toBe(200);
      expect(Array.isArray(protectedRead.body)).toBe(true);

      const { user } = await lookUp(addressA);

      expect(typeof user?.email_confirmed_at).toBe("string");
    }, 60_000);

    it("accepts a code only once", async () => {
      await post("/auth/verify")
        .send({ email: addressA, code: emailedCode(addressA) })
        .expect(401, { error: "Unauthorized" });
    }, 60_000);

    it("answers a wrong code like any other: the generic 401", async () => {
      await post("/auth/verify")
        .send({ email: addressA, code: "000000" })
        .expect(401, { error: "Unauthorized" });
    }, 60_000);

    it("signs in with the same credentials once confirmed, and the password is still the original", async () => {
      // A second sign-up for a CONFIRMED address: the same 202, nothing sent,
      // and the account keeps its password.
      const before = sender.sent.length;

      await post("/auth/signup")
        .send({ email: addressA, password: otherPasswordA })
        .expect(202, { status: "verification_sent" });

      expect(sender.sent).toHaveLength(before);

      const login = await post("/auth/login")
        .send({ email: addressA, password: passwordA })
        .expect(200);

      expect(authSessionResponseSchema.parse(login.body).user.email).toBe(
        addressA.toLowerCase(),
      );
      await post("/auth/login")
        .send({ email: addressA, password: otherPasswordA })
        .expect(401, { error: "Unauthorized" });
    }, 60_000);

    it("sends nothing on a resend for a confirmed address or for one with no account, and creates no account", async () => {
      const before = sender.sent.length;

      await post("/auth/signup/resend")
        .send({ email: addressA })
        .expect(202, { status: "verification_sent" });
      await post("/auth/signup/resend")
        .send({ email: unknownAddress })
        .expect(202, { status: "verification_sent" });

      expect(sender.sent).toHaveLength(before);

      const { user, error } = await lookUp(unknownAddress);

      expect(user).toBeNull();
      expect(error?.code).toBe("user_not_found");
    }, 60_000);

    it("lets a later sign-up win over a pre-registered unconfirmed account, and only the new password works", async () => {
      // Someone registers the address with a password of their own...
      await post("/auth/signup")
        .send({ email: addressB, password: attackerPasswordB })
        .expect(202);
      const attackersCode = emailedCode(addressB);

      // ...then the real owner signs up with theirs.
      await post("/auth/signup")
        .send({ email: addressB, password: passwordB })
        .expect(202);
      const ownersCode = emailedCode(addressB);

      expect(ownersCode).not.toBe(attackersCode);
      await post("/auth/verify")
        .send({ email: addressB, code: attackersCode })
        .expect(401, { error: "Unauthorized" });
      await post("/auth/verify")
        .send({ email: addressB, code: ownersCode })
        .expect(200);

      await post("/auth/login")
        .send({ email: addressB, password: passwordB })
        .expect(200);
      await post("/auth/login")
        .send({ email: addressB, password: attackerPasswordB })
        .expect(401, { error: "Unauthorized" });
    }, 60_000);

    it("deletes the throwaway users and proves they are gone", async () => {
      for (const address of [addressA, addressB]) {
        const { user } = await lookUp(address);

        expect(
          user,
          "the throwaway user exists before deletion",
        ).not.toBeNull();

        const deleted = await admin.deleteUser(user?.id as string);

        expect(deleted.error).toBeNull();

        // Gone by id, and gone by address.
        const byId = await admin.getUserById(user?.id as string);

        expect(byId.data.user).toBeNull();
        expect(byId.error?.status).toBe(404);
        expect((await lookUp(address)).error?.code).toBe("user_not_found");
      }
    }, 60_000);
  },
);
