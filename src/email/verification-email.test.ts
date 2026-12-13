import { describe, expect, it } from "vitest";
import {
  buildVerificationEmail,
  VERIFICATION_EMAIL_SUBJECT,
} from "./verification-email";

const base = {
  to: "someone@example.test",
  code: "739104",
  expiresInMinutes: 60,
};

describe("buildVerificationEmail", () => {
  it("addresses the recipient and carries the code in both the text and the HTML", () => {
    const message = buildVerificationEmail(base);

    expect(message.to).toBe(base.to);
    expect(message.subject).toBe(VERIFICATION_EMAIL_SUBJECT);
    expect(message.text).toContain("739104");
    expect(message.html).toContain("739104");
  });

  it("states when the code expires, in the right plural", () => {
    expect(buildVerificationEmail(base).text).toContain(
      "expires in 60 minutes",
    );
    expect(buildVerificationEmail(base).html).toContain(
      "expires in 60 minutes",
    );
    expect(
      buildVerificationEmail({ ...base, expiresInMinutes: 1 }).text,
    ).toContain("expires in 1 minute.");
  });

  it("contains no link and nothing that points at Supabase", () => {
    const message = buildVerificationEmail(base);
    const everything = `${message.subject}${message.text}${message.html}`;

    expect(everything).not.toMatch(/https?:|href|<a\b|supabase/i);
  });

  it("is a complete HTML document with only simple markup", () => {
    const { html } = buildVerificationEmail(base);

    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).not.toMatch(/<script|<img|<iframe|<link/i);
  });

  it.each(["", "12345", "12345678901", "abc123", "123 456", "<b>123456</b>"])(
    "refuses a code that is not 6 to 10 digits (%j), without repeating it",
    (code) => {
      let message = "";

      try {
        buildVerificationEmail({ ...base, code });
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toBe("Verification code must be 6 to 10 digits");
    },
  );

  it.each(["000000", "123456", "9876543210"])("accepts %s", (code) => {
    expect(() => buildVerificationEmail({ ...base, code })).not.toThrow();
  });
});
