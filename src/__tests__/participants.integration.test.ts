import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../app.module";
import { configureApplication } from "../app.bootstrap";
import { SupabaseJwtVerifier } from "../auth/supabase-jwt-verifier";
import type { RequestAuth, VerifiedSupabaseClaims } from "../auth/types";
import { hasRlsRuntimeEnvironment } from "../config/environment";
import { utcNowStoredDate } from "../domain/time";
import { createTravelerResponseSchema } from "../dtos/traveler";
import { createTripResponseSchema } from "../dtos/trip";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import {
  acceptInvitationAsInvitee,
  closePrivilegedFixture,
} from "./testing/privileged-fixture";

/*
 * Hosted proof of the participant invitation rules (step 52), with two fixed
 * accounts wiped before and after. A owns the trip; B is another person.
 *
 * An owner may put their OWN travelers on the trip with any status, but another
 * person's traveler only as a PENDING invitation with no document access;
 * accepting is the invitee's own future command (stood in for here by the
 * privileged fixture). Step 51's display-name function only shows ACCEPTED
 * participants, so a pending invitee's name stays hidden.
 */

const ids = {
  a: "98300000-0000-4000-8000-000000000001",
  b: "98300000-0000-4000-8000-000000000002",
} as const;
type Who = keyof typeof ids;
const tokens: Record<Who, string> = {
  a: "participants-integration-token-a",
  b: "participants-integration-token-b",
};

function claimsFor(who: Who): VerifiedSupabaseClaims {
  return {
    aud: "authenticated",
    email: `participants-${who}@seed.cadence.local`,
    exp: 4_102_444_800,
    iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
    role: "authenticated",
    sub: ids[who],
  };
}

const authFor = (who: Who): RequestAuth => ({
  accountId: ids[who],
  claims: claimsFor(who),
  travelerProfileId: null,
  userId: ids[who],
});

const httpServer = (app: INestApplication): Server =>
  app.getHttpServer() as Server;

describe.skipIf(!hasRlsRuntimeEnvironment())(
  "Nest hosted participant invitation rules through rls_client",
  () => {
    let app: INestApplication;
    let rls: RlsUnitOfWork;
    let tripId: string;
    const traveler: Record<string, string> = {};

    const as = (who: Who, test: request.Test) =>
      test.set("Authorization", `Bearer ${tokens[who]}`);
    const get = (who: Who, path: string) =>
      as(who, request(httpServer(app)).get(path));
    const post = (who: Who, path: string, body: object) =>
      as(who, request(httpServer(app)).post(path)).send(body);
    const patch = (who: Who, path: string, body: object) =>
      as(who, request(httpServer(app)).patch(path)).send(body);

    const participantsSeenBy = async (who: Who) =>
      createTripResponseSchema.parse(
        (await get(who, `/trips/${tripId}`).expect(200)).body,
      ).participants;

    /** The row as the database really holds it (privileged, read-only). */
    const rowCount = (travelerId: string) =>
      rls.execute(authFor("a"), (tx) =>
        tx.tripParticipant.count({ where: { tripId, travelerId } }),
      );

    async function wipe(): Promise<void> {
      for (const who of Object.keys(ids) as Who[]) {
        await rls.execute(authFor(who), async (tx) => {
          await tx.trip.deleteMany({ where: { ownerId: ids[who] } });
          await tx.travelerProfile.deleteMany({ where: { ownerId: ids[who] } });
        });
      }
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(SupabaseJwtVerifier)
        .useValue({
          verify: vi.fn((token: string) => {
            const who = (Object.keys(tokens) as Who[]).find(
              (key) => tokens[key] === token,
            );

            return who === undefined
              ? Promise.reject(new Error("Invalid token"))
              : Promise.resolve(claimsFor(who));
          }),
        })
        .compile();

      app = moduleRef.createNestApplication();
      await configureApplication(app as NestExpressApplication);
      rls = app.get(RlsUnitOfWork);
      await wipe();

      for (const who of ["a", "b"] as Who[]) {
        await as(who, request(httpServer(app)).put("/profile"))
          .send({
            avatarUrl: null,
            baseCurrency: "EUR",
            displayName: `Participants Integration ${who.toUpperCase()}`,
            homeIanaZone: "Europe/Paris",
            locale: "fr-FR",
          })
          .expect(200);
      }

      const created = async (who: Who, body: object) =>
        createTravelerResponseSchema.parse(
          (await post(who, "/travelers", body).expect(201)).body,
        ).id;
      traveler["a"] = await created("a", {
        firstName: "Ada",
        lastName: "Owner",
        linkToAuthenticatedAccount: true,
      });
      // A traveler A created for someone in their care: A controls it.
      traveler["child"] = await created("a", {
        firstName: "Kid",
        lastName: "Owner",
      });
      traveler["b"] = await created("b", {
        firstName: "Bea",
        lastName: "Guest",
        linkToAuthenticatedAccount: true,
      });

      const trip = await post("a", "/trips", {
        title: "Invitation rules",
        destination: { source: "iata", iataCode: "NRT" },
        startDate: "2027-06-01",
        endDate: "2027-06-08",
        status: "planned",
      }).expect(201);
      tripId = createTripResponseSchema.parse(trip.body).id;
    }, 90_000);

    afterAll(async () => {
      await wipe();
      await closePrivilegedFixture();
      await app.close();
    }, 90_000);

    it("lets the owner add their OWN travelers with any status", async () => {
      // The owner's own traveler is on the trip since POST /trips (accepted); a
      // traveler they created for someone in their care is theirs too.
      const response = await post("a", `/trips/${tripId}/participants`, {
        travelerId: traveler["child"],
        role: "viewer",
        inviteStatus: "accepted",
        canViewDocuments: true,
      }).expect(201);

      expect(response.body).toMatchObject({
        inviteStatus: "accepted",
        canViewDocuments: true,
      });
    }, 60_000);

    it("refuses another person's traveler as ACCEPTED, with a 403 and a code, and adds nothing", async () => {
      const response = await post("a", `/trips/${tripId}/participants`, {
        travelerId: traveler["b"],
        role: "viewer",
        inviteStatus: "accepted",
      }).expect(403);

      expect(response.body).toMatchObject({ code: "FORBIDDEN" });
      expect(await rowCount(traveler["b"] as string)).toBe(0);
    }, 60_000);

    it("refuses an invitation that already grants document access", async () => {
      await post("a", `/trips/${tripId}/participants`, {
        travelerId: traveler["b"],
        role: "viewer",
        inviteStatus: "pending",
        canViewDocuments: true,
      }).expect(403);

      expect(await rowCount(traveler["b"] as string)).toBe(0);
    }, 60_000);

    let invitationId: string;

    it("allows it as PENDING, and the pending invitee's name stays invisible", async () => {
      const response = await post("a", `/trips/${tripId}/participants`, {
        travelerId: traveler["b"],
        role: "viewer",
        inviteStatus: "pending",
      }).expect(201);
      invitationId = (response.body as { id: string }).id;

      const seen = await participantsSeenBy("a");
      const invited = seen.find((p) => p.id === invitationId);
      expect(invited).toMatchObject({
        inviteStatus: "pending",
        displayName: null,
      });
      expect(
        seen.find((p) => p.travelerId === traveler["a"])?.displayName,
      ).toBe("Ada Owner");

      // The invitee cannot see the trip, nor read names, until they accept.
      await get("b", `/trips/${tripId}`).expect(404);
    }, 60_000);

    it("does not let the owner accept for the invitee, by PATCH either", async () => {
      const refused = await patch(
        "a",
        `/trips/${tripId}/participants/${invitationId}`,
        { inviteStatus: "accepted" },
      ).expect(403);
      expect(refused.body).toMatchObject({ code: "FORBIDDEN" });

      await patch("a", `/trips/${tripId}/participants/${invitationId}`, {
        canViewDocuments: true,
      }).expect(403);

      const seen = await participantsSeenBy("a");
      expect(seen.find((p) => p.id === invitationId)).toMatchObject({
        inviteStatus: "pending",
        displayName: null,
      });
    }, 60_000);

    it("still lets the owner change what does not accept for anyone (the role of a pending invitation)", async () => {
      const response = await patch(
        "a",
        `/trips/${tripId}/participants/${invitationId}`,
        { role: "editor" },
      ).expect(200);

      expect(response.body).toMatchObject({
        role: "editor",
        inviteStatus: "pending",
      });
    }, 60_000);

    it("does not let the invitee accept through the API either (their own command does not exist yet)", async () => {
      await patch("b", `/trips/${tripId}/participants/${invitationId}`, {
        inviteStatus: "accepted",
      }).expect(404);
    }, 60_000);

    it("shows the name, and lets the owner edit the row, once the invitee has accepted", async () => {
      await acceptInvitationAsInvitee(invitationId, utcNowStoredDate());

      const seen = await participantsSeenBy("a");
      expect(seen.find((p) => p.id === invitationId)).toMatchObject({
        inviteStatus: "accepted",
        displayName: "Bea Guest",
      });
      expect(
        (await participantsSeenBy("b")).find((p) => p.id === invitationId)
          ?.displayName,
      ).toBe("Bea Guest");

      // An accepted participant's role and document access stay the owner's to edit.
      const edited = await patch(
        "a",
        `/trips/${tripId}/participants/${invitationId}`,
        { role: "viewer", canViewDocuments: true },
      ).expect(200);
      expect(edited.body).toMatchObject({
        role: "viewer",
        canViewDocuments: true,
      });
    }, 60_000);
  },
);
