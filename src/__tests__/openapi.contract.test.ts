import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AppModule } from "../app.module";
import { configureApplication } from "../app.bootstrap";
import { SupabaseJwtVerifier } from "../auth/supabase-jwt-verifier";
import type { VerifiedSupabaseClaims } from "../auth/types";
import { IDENTITY_REPOSITORY } from "../constants/repository-tokens.constants";
import { PrismaService } from "../repositories/prisma.service";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";

const accountId = "10000000-0000-4000-8000-000000000001";
const claims: VerifiedSupabaseClaims = {
  aud: "authenticated",
  exp: 4_102_444_800,
  iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
  role: "authenticated",
  sub: accountId,
};

const expectedPaths = [
  "/auth/login",
  "/auth/logout",
  "/auth/refresh",
  "/auth/signup",
  "/auth/signup/resend",
  "/auth/verify",
  "/bookings/{bookingId}/travelers",
  "/bookings/{bookingId}/travelers/{bookingTravelerId}",
  "/connections",
  "/connections/{connectionId}",
  "/connections/{connectionId}/accept",
  "/connections/{connectionId}/decline",
  "/health",
  "/openapi.json",
  "/people/by-handle/{handle}",
  "/profile",
  "/profile/handle",
  "/travelers",
  "/travelers/{travelerId}",
  "/trips",
  "/trips/{tripId}",
  "/trips/{tripId}/bookings",
  "/trips/{tripId}/bookings/{bookingId}",
  "/trips/{tripId}/participants",
  "/trips/{tripId}/participants/{participantId}",
  "/trips/{tripId}/violations",
] as const;

/** Reachable without a bearer token: they carry no `security` requirement. */
const publicPaths = [
  "/health",
  "/auth/login",
  "/auth/refresh",
  "/auth/signup",
  "/auth/signup/resend",
  "/auth/verify",
];

const expectedOperations = [
  ["get", "/health", 200],
  ["post", "/auth/login", 200],
  ["post", "/auth/refresh", 200],
  ["post", "/auth/signup", 202],
  ["post", "/auth/signup/resend", 202],
  ["post", "/auth/verify", 200],
  ["post", "/auth/logout", 204],
  ["get", "/openapi.json", 200],
  ["get", "/profile", 200],
  ["put", "/profile", 200],
  ["put", "/profile/handle", 200],
  ["get", "/people/by-handle/{handle}", 200],
  ["post", "/connections", 201],
  ["get", "/connections", 200],
  ["post", "/connections/{connectionId}/accept", 200],
  ["post", "/connections/{connectionId}/decline", 200],
  ["delete", "/connections/{connectionId}", 200],
  ["post", "/travelers", 201],
  ["get", "/travelers", 200],
  ["get", "/travelers/{travelerId}", 200],
  ["patch", "/travelers/{travelerId}", 200],
  ["delete", "/travelers/{travelerId}", 200],
  ["post", "/trips", 201],
  ["get", "/trips", 200],
  ["get", "/trips/{tripId}", 200],
  ["patch", "/trips/{tripId}", 200],
  ["delete", "/trips/{tripId}", 200],
  ["post", "/trips/{tripId}/participants", 201],
  ["get", "/trips/{tripId}/participants", 200],
  ["get", "/trips/{tripId}/participants/{participantId}", 200],
  ["patch", "/trips/{tripId}/participants/{participantId}", 200],
  ["delete", "/trips/{tripId}/participants/{participantId}", 200],
  ["get", "/trips/{tripId}/violations", 200],
  ["post", "/trips/{tripId}/bookings", 201],
  ["get", "/trips/{tripId}/bookings", 200],
  ["get", "/trips/{tripId}/bookings/{bookingId}", 200],
  ["patch", "/trips/{tripId}/bookings/{bookingId}", 200],
  ["delete", "/trips/{tripId}/bookings/{bookingId}", 200],
  ["post", "/bookings/{bookingId}/travelers", 201],
  ["get", "/bookings/{bookingId}/travelers", 200],
  ["get", "/bookings/{bookingId}/travelers/{bookingTravelerId}", 200],
  ["patch", "/bookings/{bookingId}/travelers/{bookingTravelerId}", 200],
  ["delete", "/bookings/{bookingId}/travelers/{bookingTravelerId}", 200],
] as const;

const openApiOperationSchema = z
  .object({
    responses: z.record(z.string(), z.unknown()),
    security: z.array(z.record(z.string(), z.array(z.string()))).optional(),
  })
  .passthrough();

const openApiContractSchema = z.object({
  openapi: z.string(),
  info: z.object({ title: z.string(), version: z.string() }).passthrough(),
  components: z
    .object({
      securitySchemes: z.object({
        bearerAuth: z
          .object({
            bearerFormat: z.string(),
            scheme: z.string(),
            type: z.string(),
          })
          .passthrough(),
      }),
    })
    .passthrough(),
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
});

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

describe("Nest Express and OpenAPI contract", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(RlsUnitOfWork)
      .useValue({
        executeWithVerifiedClaims: (
          _claims: VerifiedSupabaseClaims,
          operation: (transaction: object) => Promise<unknown>,
        ) => operation({}),
      })
      .overrideProvider(IDENTITY_REPOSITORY)
      .useValue({
        findCurrentTravelerProfileId: vi.fn().mockResolvedValue(null),
      })
      .overrideProvider(SupabaseJwtVerifier)
      .useValue({
        verify: vi.fn((token: string) =>
          token === "valid"
            ? Promise.resolve(claims)
            : Promise.reject(new Error("Invalid token")),
        ),
      })
      .compile();

    app = moduleRef.createNestApplication();
    await configureApplication(app as NestExpressApplication);
  });

  afterAll(async () => {
    await app.close();
  });

  it("runs on the default Express adapter and keeps only health public", async () => {
    expect(app.getHttpAdapter().getType()).toBe("express");
    await request(httpServer(app)).get("/health").expect(200);
    await request(httpServer(app)).get("/openapi.json").expect(401, {
      error: "Unauthorized",
    });
  });

  it("serves the authenticated OpenAPI document with every existing operation", async () => {
    const response = await request(httpServer(app))
      .get("/openapi.json")
      .set("Authorization", "Bearer valid")
      .expect(200);

    const document = openApiContractSchema.parse(response.body);

    expect(document.openapi).toBe("3.0.3");
    expect(document.info).toMatchObject({
      title: "Cadence API",
      version: "0.0.0",
    });
    expect(document.components.securitySchemes.bearerAuth).toMatchObject({
      bearerFormat: "JWT",
      scheme: "bearer",
      type: "http",
    });
    expect(Object.keys(document.paths).sort()).toEqual(expectedPaths);

    for (const [method, path, successStatus] of expectedOperations) {
      const operation = openApiOperationSchema.parse(
        document.paths[path]?.[method],
      );
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(
        operation.responses[String(successStatus)],
        `${method.toUpperCase()} ${path} response ${successStatus}`,
      ).toBeDefined();
      if (publicPaths.includes(path)) {
        expect(operation.security, `${path} is public`).toBeUndefined();
      } else {
        expect(operation.security).toEqual([{ bearerAuth: [] }]);
      }
    }

    const operationCount = Object.values(document.paths).reduce(
      (count, pathItem) =>
        count +
        Object.keys(pathItem).filter((key) =>
          ["delete", "get", "patch", "post", "put"].includes(key),
        ).length,
      0,
    );
    expect(operationCount).toBe(43);
  });

  it("documents the sign-up routes: their bodies, their 202 answers, and 401 only where it can happen", async () => {
    const response = await request(httpServer(app))
      .get("/openapi.json")
      .set("Authorization", "Bearer valid")
      .expect(200);
    const document = openApiContractSchema.parse(response.body);
    const operation = (path: string) =>
      openApiOperationSchema.parse(document.paths[path]?.["post"]);
    const responseCodes = (path: string) =>
      Object.keys(operation(path).responses).sort();

    expect(responseCodes("/auth/signup")).toEqual(["202", "400", "429", "503"]);
    expect(responseCodes("/auth/signup/resend")).toEqual([
      "202",
      "400",
      "429",
      "503",
    ]);
    // A wrong code is a 401, like a wrong password.
    expect(responseCodes("/auth/verify")).toEqual([
      "200",
      "400",
      "401",
      "429",
      "503",
    ]);

    const schemas = z
      .object({
        components: z.object({
          schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
        }),
      })
      .parse(response.body).components.schemas;

    for (const [name, required] of [
      ["SignupDto", ["email", "password"]],
      ["ResendDto", ["email"]],
      ["VerifyDto", ["email", "code"]],
    ] as const) {
      expect(schemas[name]?.["required"], name).toEqual(required);
      expect(schemas[name]?.["additionalProperties"], name).toBe(false);
    }
    expect(JSON.stringify(schemas["SignupDto"])).toContain('"minLength":8');
    // Both 202 answers are the same fixed shape, with no code in it.
    for (const path of ["/auth/signup", "/auth/signup/resend"]) {
      expect(JSON.stringify(operation(path).responses["202"]), path).toContain(
        "#/components/schemas/SignupAcceptedResponseDto_Output",
      );
    }
    const accepted = JSON.stringify(
      schemas["SignupAcceptedResponseDto_Output"],
    );
    expect(accepted).toContain("verification_sent");
    expect(accepted).not.toMatch(/code|password|token/i);
  });

  it("documents the trip contract: destination code, embedded participants and the optional error code", async () => {
    const response = await request(httpServer(app))
      .get("/openapi.json")
      .set("Authorization", "Bearer valid")
      .expect(200);
    const schemas = z
      .object({
        components: z.object({
          schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
        }),
      })
      .parse(response.body).components.schemas;
    const properties = (name: string): Record<string, unknown> =>
      z
        .record(z.string(), z.unknown())
        .parse(schemas[name]?.["properties"] ?? {});
    const required = (name: string): unknown[] =>
      z.array(z.unknown()).parse(schemas[name]?.["required"] ?? []);

    // The same shape on create, list, get and update.
    for (const name of [
      "CreateTripResponseDto_Output",
      "GetTripResponseDto_Output",
      "UpdateTripResponseDto_Output",
    ]) {
      expect(Object.keys(properties(name)), name).toEqual(
        expect.arrayContaining(["destinationIataCode", "participants"]),
      );
      expect(required(name), name).toEqual(
        expect.arrayContaining(["destinationIataCode", "participants"]),
      );
    }

    // Errors keep `error` and may add a stable `code` and the `field` at fault.
    expect(Object.keys(properties("ErrorResponseDto")).sort()).toEqual([
      "code",
      "error",
      "field",
    ]);
    expect(required("ErrorResponseDto")).toEqual(["error"]);

    // Every code is in the document: as an enum value and in the description.
    const codeSchema = z
      .object({ enum: z.array(z.string()), description: z.string() })
      .parse(properties("ErrorResponseDto")["code"]);
    expect(codeSchema.enum.length).toBeGreaterThan(30);
    for (const code of codeSchema.enum) {
      expect(code).toMatch(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/);
      expect(codeSchema.description, code).toContain(`\`${code}\``);
    }
    expect(codeSchema.enum).toEqual(
      expect.arrayContaining([
        "TRAVELERS_REQUIRED",
        "TRAVELER_REQUIRED",
        "DATE_RANGE_INVALID",
        "VALIDATION_FAILED",
        "COORDINATES_NO_ZONE",
        "HANDLE_INVALID",
        "HANDLE_RESERVED",
        "HANDLE_TAKEN",
        "HANDLE_NOT_FOUND",
      ]),
    );
  });

  it("documents the handle contract: the profile's handle, its own route, the exact lookup and the 429", async () => {
    const response = await request(httpServer(app))
      .get("/openapi.json")
      .set("Authorization", "Bearer valid")
      .expect(200);
    const document = z
      .object({
        components: z.object({
          schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
        }),
        paths: z.record(z.string(), z.record(z.string(), z.unknown())),
      })
      .parse(response.body);
    const schemas = document.components.schemas;
    const properties = (name: string): Record<string, unknown> =>
      z
        .record(z.string(), z.unknown())
        .parse(schemas[name]?.["properties"] ?? {});
    const required = (name: string): unknown[] =>
      z.array(z.unknown()).parse(schemas[name]?.["required"] ?? []);
    const responsesOf = (path: string, method: string): string[] =>
      Object.keys(
        z
          .object({ responses: z.record(z.string(), z.unknown()) })
          .parse(document.paths[path]?.[method]).responses,
      );

    // GET /profile and both PUTs carry the handle, null while there is none.
    for (const name of [
      "GetProfileResponseDto_Output",
      "PutProfileResponseDto_Output",
    ]) {
      expect(Object.keys(properties(name)), name).toContain("handle");
      expect(required(name), name).toContain("handle");
    }

    // The full replace does NOT take a handle: it has its own request body.
    const putProfileBody = Object.keys(properties("PutProfileDto"));
    expect(putProfileBody).toContain("displayName");
    expect(putProfileBody).not.toContain("handle");
    expect(Object.keys(properties("PutHandleDto"))).toEqual(["handle"]);

    // The lookup answers exactly three fields, whatever else the account has.
    expect(
      Object.keys(properties("PersonByHandleResponseDto_Output")).sort(),
    ).toEqual(["displayName", "handle", "isSelf"]);
    expect(required("PersonByHandleResponseDto_Output").sort()).toEqual([
      "displayName",
      "handle",
      "isSelf",
    ]);

    // Both throttled operations document the 429, and only they do.
    expect(responsesOf("/people/by-handle/{handle}", "get")).toContain("429");
    expect(responsesOf("/profile/handle", "put")).toContain("429");
    expect(responsesOf("/profile", "put")).not.toContain("429");
    expect(responsesOf("/trips", "get")).not.toContain("429");

    // The path parameter is documented, and there is no list or search route.
    const lookup = z
      .object({
        parameters: z.array(z.object({ in: z.string(), name: z.string() })),
      })
      .parse(document.paths["/people/by-handle/{handle}"]?.["get"]);
    expect(lookup.parameters).toEqual([
      expect.objectContaining({ in: "path", name: "handle" }),
    ]);
    expect(
      Object.keys(document.paths).filter((path) => path.startsWith("/people")),
    ).toEqual(["/people/by-handle/{handle}"]);
  });

  it("documents the connection contract: three fields per person, the throttled request, the answers and the new codes", async () => {
    const response = await request(httpServer(app))
      .get("/openapi.json")
      .set("Authorization", "Bearer valid")
      .expect(200);
    const document = z
      .object({
        components: z.object({
          schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
        }),
        paths: z.record(z.string(), z.record(z.string(), z.unknown())),
      })
      .parse(response.body);
    const schemas = document.components.schemas;
    const record = (value: unknown): Record<string, unknown> =>
      z.record(z.string(), z.unknown()).parse(value ?? {});
    const properties = (name: string): Record<string, unknown> =>
      record(schemas[name]?.["properties"]);
    const required = (name: string): unknown[] =>
      z.array(z.unknown()).parse(schemas[name]?.["required"] ?? []);
    const operation = (path: string, method: string) =>
      z
        .object({
          operationId: z.string(),
          parameters: z
            .array(z.object({ in: z.string(), name: z.string() }))
            .optional(),
          responses: z.record(z.string(), z.unknown()),
        })
        .parse(document.paths[path]?.[method]);

    // The request names the other person by handle and nothing else.
    expect(Object.keys(properties("PostConnectionDto"))).toEqual(["handle"]);

    // Every person of a list is exactly these three fields.
    const listProperties = properties("GetConnectionsResponseDto_Output");
    expect(Object.keys(listProperties).sort()).toEqual([
      "cadencers",
      "incoming",
      "outgoing",
    ]);
    for (const group of ["cadencers", "incoming", "outgoing"]) {
      const items = record(record(listProperties[group])["items"]);
      expect(Object.keys(record(items["properties"])).sort(), group).toEqual([
        "connectionId",
        "displayName",
        "handle",
      ]);
      expect(items["additionalProperties"], group).toBe(false);
    }

    // The request and accept answers add only the state.
    expect(
      Object.keys(properties("ConnectionStateResponseDto_Output")).sort(),
    ).toEqual(["connectionId", "displayName", "handle", "status"]);
    expect(required("ConnectionStateResponseDto_Output").sort()).toEqual([
      "connectionId",
      "displayName",
      "handle",
      "status",
    ]);
    expect(
      record(properties("ConnectionStateResponseDto_Output")["status"])["enum"],
    ).toEqual(["PENDING", "ACCEPTED"]);

    // Operation ids the web will generate its client from.
    expect(operation("/connections", "post").operationId).toBe(
      "postConnection",
    );
    expect(operation("/connections", "get").operationId).toBe("getConnections");
    expect(
      operation("/connections/{connectionId}/accept", "post").operationId,
    ).toBe("acceptConnection");
    expect(
      operation("/connections/{connectionId}/decline", "post").operationId,
    ).toBe("declineConnection");
    expect(operation("/connections/{connectionId}", "delete").operationId).toBe(
      "deleteConnection",
    );

    // Only the request is throttled, and it documents the 429.
    expect(Object.keys(operation("/connections", "post").responses)).toContain(
      "429",
    );
    for (const [path, method] of [
      ["/connections", "get"],
      ["/connections/{connectionId}/accept", "post"],
      ["/connections/{connectionId}/decline", "post"],
      ["/connections/{connectionId}", "delete"],
    ] as const) {
      expect(
        Object.keys(operation(path, method).responses),
        `${method} ${path}`,
      ).not.toContain("429");
    }

    // The three routes that act on one connection take its id in the path.
    for (const [path, method] of [
      ["/connections/{connectionId}/accept", "post"],
      ["/connections/{connectionId}/decline", "post"],
      ["/connections/{connectionId}", "delete"],
    ] as const) {
      expect(operation(path, method).parameters, `${method} ${path}`).toEqual([
        expect.objectContaining({ in: "path", name: "connectionId" }),
      ]);
    }

    // No list or search of people exists besides the exact lookup.
    expect(
      Object.keys(document.paths).filter(
        (path) => path.startsWith("/people") || path.includes("search"),
      ),
    ).toEqual(["/people/by-handle/{handle}"]);

    // The five new codes are in the documented list of codes.
    const codeDescription = String(
      record(properties("ErrorResponseDto")["code"])["description"],
    );
    for (const code of [
      "CONNECTION_NOT_FOUND",
      "HANDLE_REQUIRED",
      "ALREADY_CONNECTED",
      "REQUEST_ALREADY_SENT",
      "CANNOT_CONNECT_SELF",
    ]) {
      expect(codeDescription, code).toContain(`\`${code}\``);
    }
  });

  it("documents the booking contract: travelers on create and update, coordinates in the answer", async () => {
    const response = await request(httpServer(app))
      .get("/openapi.json")
      .set("Authorization", "Bearer valid")
      .expect(200);
    const schemas = z
      .object({
        components: z.object({
          schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
        }),
      })
      .parse(response.body).components.schemas;
    const keys = (name: string): string[] =>
      Object.keys(
        z
          .record(z.string(), z.unknown())
          .parse(schemas[name]?.["properties"] ?? {}),
      );

    expect(keys("CreateBookingDto")).toContain("travelers");
    expect(keys("UpdateBookingDto")).toContain("travelers");
    for (const name of [
      "CreateBookingResponseDto_Output",
      "GetBookingResponseDto_Output",
      "UpdateBookingResponseDto_Output",
    ]) {
      expect(keys(name), name).toEqual(
        expect.arrayContaining(["startCoordinates", "endCoordinates"]),
      );
    }
    // The kept coordinates are server-written: no input `details` variant
    // accepts a `coordinates` property.
    const variants = z
      .object({
        properties: z.object({
          details: z.object({
            oneOf: z.array(
              z.object({ properties: z.record(z.string(), z.unknown()) }),
            ),
          }),
        }),
      })
      .parse(schemas["CreateBookingDto"]).properties.details.oneOf;
    expect(variants).toHaveLength(6);
    for (const variant of variants) {
      expect(Object.keys(variant.properties)).not.toContain("coordinates");
    }
  });
});
