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
