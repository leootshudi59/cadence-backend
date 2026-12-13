import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SupabaseAdminClient } from "./supabase-admin-client";

const URL_BASE = "https://abcdefghijklmnopqrst.supabase.co";
const KEY = "service-role-canary-key-3e90";

function adminClient(): SupabaseAdminClient {
  return new SupabaseAdminClient({ url: URL_BASE, serviceRoleKey: KEY });
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("SupabaseAdminClient", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes the Auth Admin API", () => {
    const { admin } = adminClient();

    for (const method of [
      "generateLink",
      "updateUserById",
      "deleteUser",
      "getUserById",
    ] as const) {
      expect(typeof admin[method]).toBe("function");
    }
  });

  it("exposes nothing else: no client, no key, no sign-in", () => {
    // The class's whole public surface is the `admin` getter: there is no
    // method that returns the underlying client, the key or a way to sign in.
    expect(
      Object.getOwnPropertyNames(SupabaseAdminClient.prototype).sort(),
    ).toEqual(["admin", "constructor"]);
  });

  it("calls the project's admin endpoint with the service-role key as bearer and apikey", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        action_link: "x",
        email_otp: "739104",
        hashed_token: "h",
        redirect_to: "",
        verification_type: "signup",
        id: "40000000-0000-4000-8000-000000000001",
        email: "someone@example.test",
      }),
    );

    const { data, error } = await adminClient().admin.generateLink({
      type: "signup",
      email: "someone@example.test",
      password: "a-long-enough-password",
    });

    expect(error).toBeNull();
    expect(data?.properties?.email_otp).toBe("739104");
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${URL_BASE}/auth/v1/admin/generate_link`);
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(headers.get("apikey")).toBe(KEY);
  });

  it("gives every call a timeout signal", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(404, { error_code: "user_not_found" }),
    );

    await adminClient().admin.generateLink({
      type: "recovery",
      email: "someone@example.test",
    });

    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps no session: it never refreshes and never stores one", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(404, { error_code: "user_not_found" }),
    );
    const client = adminClient();

    await client.admin.generateLink({
      type: "recovery",
      email: "someone@example.test",
    });

    // Only the one admin call went out: no token refresh, no session lookup.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
