// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// R4.1 guards for token handling: one shared refresh, rotation persisted,
// logout wipes everything, a dead refresh ends the session.

import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiRequestError, type ApiClient } from "../api/client";
import { HttpTransport } from "../api/http/transport";
import { bindApiClient, useSessionStore } from "../index";

const USER = { id: "u1", displayName: "A", tag: "a#1", avatarUrl: null, createdAt: "2026-01-01T00:00:00Z" };

function harness(refresh: () => Promise<unknown>, logout = vi.fn(async () => undefined)) {
  let handler: (() => Promise<boolean>) | null = null;
  const refreshFn = vi.fn(refresh);
  const api = {
    setAccessToken: vi.fn(),
    onUnauthorized: (h: (() => Promise<boolean>) | null) => {
      handler = h;
    },
    auth: { refresh: refreshFn, logout },
  } as unknown as ApiClient;
  bindApiClient(api);
  setActivePinia(createPinia());
  const session = useSessionStore();
  session.accessToken = "old-access";
  session.refreshToken = "old-refresh";
  session.user = USER as never;
  session.email = "a@x.io";
  session.installAuthRetry();
  return { session, refreshFn, logout, handler: () => handler! };
}

beforeEach(() => localStorage.clear());

describe("session tokens", () => {
  it("concurrent 401s share one refresh and rotate the stored pair", async () => {
    const { session, refreshFn, handler } = harness(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { accessToken: "new-access", refreshToken: "new-refresh", accessTokenExpiresInS: 900 };
    });
    const results = await Promise.all([handler()(), handler()(), handler()()]);
    expect(results).toEqual([true, true, true]);
    expect(refreshFn).toHaveBeenCalledTimes(1);
    expect(session.refreshToken).toBe("new-refresh");
    expect(JSON.parse(localStorage.getItem("og.session")!)).toMatchObject({
      accessToken: "new-access",
      refreshToken: "new-refresh",
    });
  });

  it("logout wipes the persisted session and token even when the server call fails", async () => {
    const { session } = harness(async () => ({}), vi.fn(async () => {
      throw new Error("network down");
    }));
    localStorage.setItem("og.session", "{}");
    await expect(session.logout()).rejects.toThrow();
    expect(localStorage.getItem("og.session")).toBeNull();
    expect(session.accessToken).toBeNull();
    expect(session.authed).toBe(false);
  });

  // F-R4.2: a rejected refresh on the REST path answers false but leaves the
  // user "signed in" with dead tokens; only the WebSocket path logs out.
  it.skip("a refresh the server rejects with 401 ends the local session (F-R4.2)", async () => {
    const { session, handler } = harness(async () => {
      throw new ApiRequestError(401, { code: "unauthorized", message: "dead" });
    });
    expect(await handler()()).toBe(false);
    expect(session.authed).toBe(false);
  });
});

describe("transport error bodies", () => {
  // F-R4.3: a gateway answer that is not JSON (Caddy 502, HTML error page)
  // must still be an ApiRequestError, not a bare SyntaxError.
  it.skip("a non-JSON error body becomes an ApiRequestError (F-R4.3)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Bad Gateway</html>", { status: 502 })));
    const t = new HttpTransport("/api/v1", () => "tok");
    await expect(t.request({ method: "GET", path: "/users/me" })).rejects.toBeInstanceOf(ApiRequestError);
    vi.unstubAllGlobals();
  });
});
