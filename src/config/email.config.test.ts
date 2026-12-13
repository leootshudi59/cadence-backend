import { describe, expect, it } from "vitest";
import { buildEmailConfiguration } from "./email.config";

const valid = {
  EMAIL_FROM: "Cadence <no-reply@example.test>",
  RESEND_API_KEY: "re_key",
};

describe("buildEmailConfiguration", () => {
  it("reads the key and sender, defaulting the code lifetime to an hour", () => {
    expect(buildEmailConfiguration(valid)).toEqual({
      apiKey: "re_key",
      from: "Cadence <no-reply@example.test>",
      signupCodeTtlMinutes: 60,
    });
  });

  it("trims both values", () => {
    expect(
      buildEmailConfiguration({
        EMAIL_FROM: "  Cadence <no-reply@example.test>  ",
        RESEND_API_KEY: "  re_key  ",
      }),
    ).toMatchObject({
      apiKey: "re_key",
      from: "Cadence <no-reply@example.test>",
    });
  });

  it("takes the code lifetime from SIGNUP_CODE_TTL_MINUTES", () => {
    expect(
      buildEmailConfiguration({ ...valid, SIGNUP_CODE_TTL_MINUTES: "15" })
        .signupCodeTtlMinutes,
    ).toBe(15);
  });

  it.each(["0", "-5", "1.5", "soon"])(
    "refuses a code lifetime of %j",
    (ttl) => {
      expect(() =>
        buildEmailConfiguration({ ...valid, SIGNUP_CODE_TTL_MINUTES: ttl }),
      ).toThrow("SIGNUP_CODE_TTL_MINUTES must be a whole number of minutes");
    },
  );

  it.each([undefined, "", "   "])("requires RESEND_API_KEY (%j)", (key) => {
    expect(() =>
      buildEmailConfiguration({ ...valid, RESEND_API_KEY: key }),
    ).toThrow("RESEND_API_KEY must be configured");
  });

  it.each([undefined, "", "   "])("requires EMAIL_FROM (%j)", (from) => {
    expect(() =>
      buildEmailConfiguration({ ...valid, EMAIL_FROM: from }),
    ).toThrow("EMAIL_FROM must be configured");
  });
});
