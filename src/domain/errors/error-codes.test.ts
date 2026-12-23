import { describe, expect, it } from "vitest";
import {
  describeErrorCodes,
  ERROR_CODE_INFO,
  ERROR_CODES,
  fieldPath,
} from "./error-codes";

const UPPER_SNAKE_CASE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

describe("the central list of error codes", () => {
  it.each(ERROR_CODES)("%s is UPPER_SNAKE_CASE", (code) => {
    expect(code).toMatch(UPPER_SNAKE_CASE);
  });

  it("has no code twice and a key equal to its name", () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(Object.keys(ERROR_CODE_INFO)).toEqual(ERROR_CODES);
  });

  it.each(ERROR_CODES)(
    "%s has a status the API answers and a meaning",
    (code) => {
      const { meaning, status } = ERROR_CODE_INFO[code];

      expect([400, 403, 404, 409, 422]).toContain(status);
      expect(meaning.length).toBeGreaterThan(10);
    },
  );

  it("describes every code, with its status, for the OpenAPI document", () => {
    const description = describeErrorCodes();

    for (const code of ERROR_CODES) {
      expect(description).toContain(
        `\`${code}\` (${String(ERROR_CODE_INFO[code].status)})`,
      );
    }
  });

  it("names the codes step 51 shipped in lowercase, now UPPER_SNAKE_CASE", () => {
    for (const code of [
      "TRAVELER_REQUIRED",
      "IATA_CODE_UNKNOWN",
      "COORDINATES_NO_ZONE",
      "COORDINATES_AMBIGUOUS_ZONE",
      "DESTINATION_NO_NEARBY_PLACE",
    ]) {
      expect(ERROR_CODES).toContain(code);
    }
  });
});

describe("fieldPath", () => {
  it("writes a path from the body root with dots and indexes", () => {
    expect(fieldPath(["details", "segments", 0, "departure", "iataCode"])).toBe(
      "details.segments[0].departure.iataCode",
    );
    expect(fieldPath(["title"])).toBe("title");
    expect(fieldPath([0, "email"])).toBe("[0].email");
  });

  it("is undefined when no single input is at fault", () => {
    expect(fieldPath([])).toBeUndefined();
  });
});
