import {
  HttpException,
  NotFoundException,
  type ArgumentsHost,
} from "@nestjs/common";
import { ZodValidationException } from "nestjs-zod";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  AuthenticationFailedError,
  AuthRateLimitedError,
  AuthServiceUnavailableError,
  ConflictError,
  ForbiddenActionError,
  InvalidFlightScheduleError,
  InvalidInputError,
  InvalidRequestError,
  InvalidTripDateRangeError,
  NotFoundError,
  SignupRejectedError,
  TravelerRequiredError,
  UnresolvedTimezoneError,
} from "../domain/errors";
import { ApiExceptionFilter } from "./api-exception.filter";

function answer(exception: unknown, path = "/trips") {
  const json = vi.fn();
  const status = vi.fn<(code: number) => { json: typeof json }>(() => ({
    json,
  }));
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({ path }),
    }),
  } as unknown as ArgumentsHost;

  new ApiExceptionFilter().catch(exception, host);

  return {
    body: json.mock.calls[0]?.[0] as Record<string, unknown>,
    status: status.mock.calls[0]?.[0],
  };
}

function zodException(
  shape: z.ZodType,
  value: unknown,
): ZodValidationException {
  const parsed = shape.safeParse(value);
  if (parsed.success) throw new Error("the value should not parse");

  return new ZodValidationException(parsed.error);
}

describe("ApiExceptionFilter", () => {
  describe("coded answers", () => {
    it.each([
      [new NotFoundError("Trip"), 404, "TRIP_NOT_FOUND", undefined],
      [new NotFoundError("Booking"), 404, "BOOKING_NOT_FOUND", undefined],
      [
        new NotFoundError("Booking traveler"),
        404,
        "BOOKING_TRAVELER_NOT_FOUND",
        undefined,
      ],
      [
        new NotFoundError("Trip participant"),
        404,
        "PARTICIPANT_NOT_FOUND",
        undefined,
      ],
      [new NotFoundError("Traveler"), 404, "TRAVELER_NOT_FOUND", undefined],
      [new NotFoundError("Profile"), 404, "PROFILE_NOT_FOUND", undefined],
      [new NotFoundError("Something else"), 404, "NOT_FOUND", undefined],
      [new TravelerRequiredError(), 409, "TRAVELER_REQUIRED", undefined],
      [
        new ConflictError(
          "taken",
          "CONFIRMATION_NUMBER_TAKEN",
          "confirmationNumber",
        ),
        409,
        "CONFIRMATION_NUMBER_TAKEN",
        "confirmationNumber",
      ],
      [
        new InvalidRequestError("none", "TRAVELERS_REQUIRED", "travelers"),
        400,
        "TRAVELERS_REQUIRED",
        "travelers",
      ],
      [new ForbiddenActionError(), 403, "FORBIDDEN", undefined],
      [
        new InvalidTripDateRangeError("bad"),
        422,
        "DATE_RANGE_INVALID",
        "endDate",
      ],
      [
        new InvalidInputError("bad", "BUDGET_INCOMPLETE", "budgetAmount"),
        422,
        "BUDGET_INCOMPLETE",
        "budgetAmount",
      ],
      [
        new InvalidFlightScheduleError(
          "late",
          "FLIGHT_ARRIVAL_BEFORE_DEPARTURE",
          "details.segments[1].arrival.local",
        ),
        422,
        "FLIGHT_ARRIVAL_BEFORE_DEPARTURE",
        "details.segments[1].arrival.local",
      ],
      [
        new UnresolvedTimezoneError(
          "zone",
          "COORDINATES_NO_ZONE",
          "destination",
        ),
        422,
        "COORDINATES_NO_ZONE",
        "destination",
      ],
    ])("answers %s as %i %s", (exception, status, code, field) => {
      const { body, status: sent } = answer(exception);

      expect(sent).toBe(status);
      expect(body["code"]).toBe(code);
      expect(body["field"]).toBe(field);
      expect(typeof body["error"]).toBe("string");
      expect(
        Object.keys(body).every((key) =>
          ["error", "code", "field"].includes(key),
        ),
      ).toBe(true);
    });

    it("sets the field of an input error once, the first thrower winning", () => {
      const error = new InvalidInputError("x", "IATA_CODE_UNKNOWN");

      error.at("schedule.start.location.iataCode").at("somewhere.else");

      expect(error.field).toBe("schedule.start.location.iataCode");
    });
  });

  describe("validation", () => {
    const schema = z.strictObject({
      title: z.string().min(1),
      details: z.strictObject({
        segments: z.array(z.strictObject({ iataCode: z.string().length(3) })),
      }),
    });

    it("answers 400 VALIDATION_FAILED with the path of the first invalid input and no internals", () => {
      const { body, status } = answer(
        zodException(schema, {
          title: "x",
          details: { segments: [{ iataCode: "PARIS" }] },
        }),
      );

      expect(status).toBe(400);
      expect(body).toEqual({
        error: "Validation failed",
        code: "VALIDATION_FAILED",
        field: "details.segments[0].iataCode",
      });
    });

    it("names an unknown key itself", () => {
      const { body } = answer(
        zodException(schema, {
          title: "x",
          details: { segments: [] },
          admin: true,
        }),
      );

      expect(body["field"]).toBe("admin");
    });

    it("gives a plain ZodError the same shape, not the library's text", () => {
      const parsed = schema.safeParse({});
      if (parsed.success) throw new Error("should fail");

      const { body, status } = answer(parsed.error);

      expect(status).toBe(400);
      expect(body["error"]).toBe("Validation failed");
      expect(body["code"]).toBe("VALIDATION_FAILED");
    });

    it("answers an unparseable body as MALFORMED_REQUEST without the parser's message", () => {
      const parseError = Object.assign(
        new SyntaxError("Unexpected token } in JSON at position 41"),
        {
          status: 400,
          type: "entity.parse.failed",
        },
      );

      const { body, status } = answer(parseError);

      expect(status).toBe(400);
      expect(body).toEqual({
        error: "Malformed request",
        code: "MALFORMED_REQUEST",
      });
    });
  });

  describe("other answers", () => {
    it("keeps 401, 429 and 503 free of a code", () => {
      for (const [exception, status] of [
        [new AuthenticationFailedError(), 401],
        [new AuthRateLimitedError(), 429],
        [new AuthServiceUnavailableError(), 503],
        [new HttpException("x", 401), 401],
      ] as const) {
        const { body, status: sent } = answer(exception);

        expect(sent).toBe(status);
        expect(Object.keys(body)).toEqual(["error"]);
      }
    });

    it("gives a route that does not exist a NOT_FOUND code", () => {
      const { body, status } = answer(
        new NotFoundException("Cannot GET /nope"),
      );

      expect(status).toBe(404);
      expect(body).toEqual({ error: "Cannot GET /nope", code: "NOT_FOUND" });
    });

    it("never describes an unexpected failure", () => {
      const { body, status } = answer(
        new Error("password=hunter2 in connection string"),
      );

      expect(status).toBe(500);
      expect(body).toEqual({ error: "Internal server error" });
    });
  });

  describe("the auth routes keep their generic answers", () => {
    it.each([
      new InvalidRequestError("none", "TRAVELERS_REQUIRED", "travelers"),
      new InvalidInputError("x", "IATA_CODE_UNKNOWN", "destination"),
      new ConflictError("x", "TRAVELER_REQUIRED", "x"),
      new NotFoundError("Trip"),
      new SignupRejectedError("weak_password"),
    ])(
      "answers %s with an error text and nothing else under /auth/",
      (exception) => {
        const { body } = answer(exception, "/auth/signup");

        expect(Object.keys(body)).toEqual(["error"]);
      },
    );

    it("drops the field of a validation failure on an auth route", () => {
      const { body, status } = answer(
        zodException(z.strictObject({ email: z.email() }), { email: "nope" }),
        "/auth/login",
      );

      expect(status).toBe(400);
      expect(body).toEqual({ error: "Validation failed" });
    });
  });
});
