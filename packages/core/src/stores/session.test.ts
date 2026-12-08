// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// Login challenge (BUG-26): verifyOtp must present the challenge id the
// matching requestOtp returned, and refuse to run without one.

import { createPinia, setActivePinia } from "pinia";
import { describe, expect, it, vi } from "vitest";

import { bindApiClient, useSessionStore } from "../index";
import type { ApiClient } from "../api/client";

function fakeApi() {
  const verifyOtp = vi.fn(async () => ({
    needsProfile: true,
    accessToken: "a",
    accessTokenExpiresInS: 900,
    refreshToken: "r",
    user: null,
  }));
  const requestOtp = vi.fn(async () => ({
    challengeId: "chal-1",
    otpExpiresInS: 600,
    resendAvailableInS: 60,
  }));
  const api = {
    setAccessToken: vi.fn(),
    auth: { requestOtp, verifyOtp },
  } as unknown as ApiClient;
  return { api, requestOtp, verifyOtp };
}

describe("session store login challenge", () => {
  it("sends the challenge id of the last request with the code", async () => {
    const { api, verifyOtp } = fakeApi();
    bindApiClient(api);
    setActivePinia(createPinia());
    const session = useSessionStore();
    await session.requestOtp("a@x.io");
    await session.verifyOtp("123456", "phone");
    expect(verifyOtp).toHaveBeenCalledWith({
      email: "a@x.io",
      challengeId: "chal-1",
      code: "123456",
      deviceName: "phone",
    });
  });

  it("refuses to verify before any code was requested", async () => {
    const { api, verifyOtp } = fakeApi();
    bindApiClient(api);
    setActivePinia(createPinia());
    await expect(useSessionStore().verifyOtp("123456", "phone")).rejects.toThrow(/pending/);
    expect(verifyOtp).not.toHaveBeenCalled();
  });
});

// BUG-25: after a 401 the HTTP client asks the session to refresh; concurrent
// 401s must share one refresh because the refresh token rotates
describe("session 401 refresh", () => {
  it("registers a refresh handler once signed in and shares one refresh", async () => {
    let handler: (() => Promise<boolean>) | null = null;
    const refresh = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return { accessToken: "a2", accessTokenExpiresInS: 900, refreshToken: "r2" };
    });
    const api = {
      setAccessToken: vi.fn(),
      onUnauthorized: (h: typeof handler) => { handler = h; },
      auth: {
        requestOtp: async () => ({ challengeId: "c", otpExpiresInS: 600, resendAvailableInS: 60 }),
        verifyOtp: async () => ({
          needsProfile: false, accessToken: "a", accessTokenExpiresInS: 900, refreshToken: "r",
          user: { id: "u", displayName: "U", tag: "u#1", avatarUrl: null, createdAt: "2026-01-01T00:00:00Z" },
        }),
        refresh,
      },
    } as unknown as ApiClient;
    bindApiClient(api);
    setActivePinia(createPinia());
    const session = useSessionStore();
    await session.requestOtp("u@x.io");
    await session.verifyOtp("123456", "phone");
    expect(handler).toBeTypeOf("function");
    const [a, b] = await Promise.all([handler!(), handler!()]);
    expect([a, b]).toEqual([true, true]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(api.setAccessToken).toHaveBeenLastCalledWith("a2");
  });

  it("reports a failed refresh as false so the 401 surfaces", async () => {
    let handler: (() => Promise<boolean>) | null = null;
    const api = {
      setAccessToken: vi.fn(),
      onUnauthorized: (h: typeof handler) => { handler = h; },
      auth: {
        requestOtp: async () => ({ challengeId: "c", otpExpiresInS: 600, resendAvailableInS: 60 }),
        verifyOtp: async () => ({
          needsProfile: false, accessToken: "a", accessTokenExpiresInS: 900, refreshToken: "r",
          user: { id: "u", displayName: "U", tag: "u#1", avatarUrl: null, createdAt: "2026-01-01T00:00:00Z" },
        }),
        refresh: async () => { throw new Error("dead"); },
      },
    } as unknown as ApiClient;
    bindApiClient(api);
    setActivePinia(createPinia());
    const session = useSessionStore();
    await session.requestOtp("u@x.io");
    await session.verifyOtp("123456", "phone");
    await expect(handler!()).resolves.toBe(false);
  });
});

