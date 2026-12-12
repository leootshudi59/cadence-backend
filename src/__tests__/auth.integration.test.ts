import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { DateTime } from "luxon";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { configureApplication } from "../app.bootstrap";
import {
  authSessionResponseSchema,
  type AuthSessionResponse,
} from "../dtos/auth";
import { hasAuthTestEnvironment } from "./auth-test-environment";

/*
 * Hosted proof of the auth proxy against the real Supabase project, with the
 * real JWT verifier: nothing is mocked. It needs the dev test account
 * (AUTH_TEST_EMAIL / AUTH_TEST_PASSWORD) and a real SUPABASE_ANON_KEY; without
 * them the whole suite is skipped. It creates no data, and credentials are
 * never printed or put in an assertion message.
 */

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

function requireEnv(name: "AUTH_TEST_EMAIL" | "AUTH_TEST_PASSWORD"): string {
  const value = process.env[name];

  if (value === undefined || value.length === 0) {
    throw new Error(`${name} must be configured`);
  }

  return value;
}

describe.skipIf(!hasAuthTestEnvironment())(
  "Nest hosted auth proxy against Supabase Auth",
  () => {
    let app: INestApplication;
    let first: AuthSessionResponse;
    let second: AuthSessionResponse;

    async function trips(accessToken: string): Promise<request.Response> {
      return request(httpServer(app))
        .get("/trips")
        .set("Authorization", `Bearer ${accessToken}`);
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      app = moduleRef.createNestApplication();
      await configureApplication(app as NestExpressApplication);
    }, 60_000);

    afterAll(async () => {
      await app.close();
    });

    it("logs in with the dev account and returns a session whose access token the API accepts", async () => {
      const response = await request(httpServer(app))
        .post("/auth/login")
        .send({
          email: requireEnv("AUTH_TEST_EMAIL"),
          password: requireEnv("AUTH_TEST_PASSWORD"),
        })
        .expect(200);

      first = authSessionResponseSchema.parse(response.body);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(
        DateTime.fromISO(first.expiresAt).diffNow().as("seconds"),
      ).toBeGreaterThan(0);
      expect(first.user.email.toLowerCase()).toBe(
        requireEnv("AUTH_TEST_EMAIL").toLowerCase(),
      );

      // The existing guard verifies the Supabase JWT, unchanged.
      const protectedRead = await trips(first.accessToken);
      expect(protectedRead.status).toBe(200);
      expect(Array.isArray(protectedRead.body)).toBe(true);
    }, 60_000);

    it("refreshes the session and the new access token works too", async () => {
      const response = await request(httpServer(app))
        .post("/auth/refresh")
        .send({ refreshToken: first.refreshToken })
        .expect(200);

      second = authSessionResponseSchema.parse(response.body);
      expect(second.user.id).toBe(first.user.id);
      expect(second.accessToken).not.toBe(first.accessToken);
      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect((await trips(second.accessToken)).status).toBe(200);
    }, 60_000);

    it("logs out, after which the refresh token is rejected", async () => {
      await request(httpServer(app))
        .post("/auth/logout")
        .set("Authorization", `Bearer ${second.accessToken}`)
        .send({ refreshToken: second.refreshToken })
        .expect(204);

      const rejected = await request(httpServer(app))
        .post("/auth/refresh")
        .send({ refreshToken: second.refreshToken });

      expect(rejected.status).toBe(401);
      expect(rejected.body).toEqual({ error: "Unauthorized" });
    }, 60_000);

    it("rejects a wrong password with the same generic 401 as an unusable refresh token", async () => {
      const wrongPassword = await request(httpServer(app))
        .post("/auth/login")
        .send({
          email: requireEnv("AUTH_TEST_EMAIL"),
          password: `${requireEnv("AUTH_TEST_PASSWORD")}-not-the-password`,
        });
      const unusableToken = await request(httpServer(app))
        .post("/auth/refresh")
        .send({ refreshToken: "not-a-real-refresh-token" });

      expect(wrongPassword.status).toBe(401);
      expect(wrongPassword.body).toEqual({ error: "Unauthorized" });
      expect(unusableToken.status).toBe(401);
      expect(unusableToken.body).toEqual(wrongPassword.body);
    }, 60_000);
  },
);
