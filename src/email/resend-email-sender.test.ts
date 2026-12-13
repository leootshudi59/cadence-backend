import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailDeliveryError } from "./email-sender";
import { RESEND_EMAILS_URL, ResendEmailSender } from "./resend-email-sender";

const API_KEY = "re_canary_api_key_9c27_never_log";
const message = {
  to: "recipient.canary@example.test",
  subject: "Subject",
  text: "Text body 739104",
  html: "<p>Html body 739104</p>",
};

function sender(): ResendEmailSender {
  return new ResendEmailSender({
    apiKey: API_KEY,
    from: "Cadence <no-reply@example.test>",
    signupCodeTtlMinutes: 60,
  });
}

function responseWithBody(status: number, body: string): Response {
  return new Response(body, { status });
}

describe("ResendEmailSender", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts the message to Resend's emails endpoint with the key as a bearer token", async () => {
    fetchMock.mockResolvedValue(responseWithBody(200, '{"id":"x"}'));

    await sender().send(message);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(RESEND_EMAILS_URL);
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(init?.body as string)).toEqual({
      from: "Cadence <no-reply@example.test>",
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  });

  it("never puts the API key anywhere but the Authorization header", async () => {
    fetchMock.mockResolvedValue(responseWithBody(200, "{}"));

    await sender().send(message);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).not.toEqual(expect.stringContaining(API_KEY));
    expect(init?.body as string).not.toContain(API_KEY);
  });

  it("gives up after a timeout of its own", async () => {
    fetchMock.mockResolvedValue(responseWithBody(200, "{}"));
    const timeout = vi.spyOn(AbortSignal, "timeout");

    await sender().send(message);

    expect(timeout).toHaveBeenCalledExactlyOnceWith(8000);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    timeout.mockRestore();
  });

  it.each([400, 401, 403, 422, 429, 500, 503])(
    "reports a %i answer as a delivery failure carrying only the status",
    async (status) => {
      fetchMock.mockResolvedValue(
        responseWithBody(
          status,
          `{"message":"cannot send to ${message.to} with ${API_KEY}"}`,
        ),
      );

      const failure = await sender()
        .send(message)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(EmailDeliveryError);
      expect((failure as EmailDeliveryError).status).toBe(status);
      const printed = JSON.stringify(failure) + String(failure);
      expect(printed).not.toContain(message.to);
      expect(printed).not.toContain(API_KEY);
    },
  );

  it("does not read the provider's response body", async () => {
    const response = responseWithBody(500, "provider said something");
    const json = vi.spyOn(response, "json");
    const text = vi.spyOn(response, "text");
    fetchMock.mockResolvedValue(response);

    await sender()
      .send(message)
      .catch(() => undefined);

    expect(json).not.toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
  });

  it.each([
    ["the network is down", new TypeError("fetch failed")],
    [
      "the call times out",
      new DOMException("The operation timed out", "TimeoutError"),
    ],
    ["an error echoes the recipient", new Error(`${message.to} ${API_KEY}`)],
  ])(
    "reports an unreachable provider when %s, dropping the cause",
    async (_label, cause) => {
      fetchMock.mockRejectedValue(cause);

      const failure = await sender()
        .send(message)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(EmailDeliveryError);
      expect((failure as EmailDeliveryError).status).toBeUndefined();
      expect((failure as Error).cause).toBeUndefined();
      const printed = JSON.stringify(failure) + String(failure);
      expect(printed).not.toContain(message.to);
      expect(printed).not.toContain(API_KEY);
    },
  );
});
