import type { ConfigService } from "@nestjs/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createClient = vi.hoisted(() => vi.fn());

vi.mock("@supabase/supabase-js", () => ({ createClient }));

import { SupabaseAuthClientFactory } from "./supabase-auth-client.factory";

const configuration = {
  getOrThrow: vi.fn(() => ({
    anonKey: "anon-key-for-the-test",
    url: "https://abcdefghijklmnopqrst.supabase.co",
  })),
} as unknown as ConfigService;

type ClientOptions = {
  auth: Record<string, unknown>;
  global: { fetch: (input: string, init?: RequestInit) => Promise<Response> };
};

describe("SupabaseAuthClientFactory", () => {
  beforeEach(() => {
    createClient.mockReset();
    createClient.mockImplementation(() => ({ id: Symbol("client") }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds the client from the project URL and the anon key only", () => {
    new SupabaseAuthClientFactory(configuration).create();

    expect(createClient).toHaveBeenCalledExactlyOnceWith(
      "https://abcdefghijklmnopqrst.supabase.co",
      "anon-key-for-the-test",
      expect.any(Object),
    );
    // Exactly URL, key and options: nothing like a service-role argument.
    expect(createClient.mock.calls[0]).toHaveLength(3);
  });

  it("keeps no session and never refreshes by itself", () => {
    new SupabaseAuthClientFactory(configuration).create();

    const options = createClient.mock.calls[0]?.[2] as ClientOptions;

    expect(options.auth).toEqual({
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    });
  });

  it("returns a new client every time", () => {
    const factory = new SupabaseAuthClientFactory(configuration);

    const first = factory.create();
    const second = factory.create();

    expect(createClient).toHaveBeenCalledTimes(2);
    expect(first).not.toBe(second);
  });

  it("gives every upstream request a timeout, and honours the caller's own abort too", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    new SupabaseAuthClientFactory(configuration).create();
    const { fetch: guardedFetch } = (
      createClient.mock.calls[0]?.[2] as ClientOptions
    ).global;

    await guardedFetch("https://example.test/token");
    const timeoutOnly = (
      fetchSpy.mock.calls[0] as unknown as [string, RequestInit]
    )[1].signal as AbortSignal;

    const callerAbort = new AbortController();
    await guardedFetch("https://example.test/token", {
      signal: callerAbort.signal,
    });
    const combined = (
      fetchSpy.mock.calls[1] as unknown as [string, RequestInit]
    )[1].signal as AbortSignal;

    expect(timeoutOnly).toBeInstanceOf(AbortSignal);
    expect(timeoutOnly.aborted).toBe(false);
    expect(combined.aborted).toBe(false);
    callerAbort.abort();
    expect(combined.aborted).toBe(true);
  });

  it("does not hide a missing configuration", () => {
    const missing = {
      getOrThrow: vi.fn(() => {
        throw new Error('Configuration key "supabaseAuth" does not exist');
      }),
    } as unknown as ConfigService;

    expect(() => new SupabaseAuthClientFactory(missing).create()).toThrow(
      /supabaseAuth/,
    );
  });
});
