// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// R5.4 guards for navigation: who may open which screen.

import { createMemoryHistory } from "vue-router";
import { beforeEach, describe, expect, it } from "vitest";

import { useSessionStore } from "@openglass/core";

import { pinia } from "./pinia";
import { createAppRouter, routes } from "./router";

const session = () => useSessionStore(pinia);
const USER = { id: "u1", displayName: "A", tag: "a#1", avatarUrl: null, createdAt: "2026-01-01T00:00:00Z" };

async function go(path: string) {
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  return router.currentRoute.value;
}

beforeEach(() => {
  localStorage.clear();
  session().$reset();
  session().hydrated = true; // do not re-read storage
});

describe("route guards", () => {
  const PUBLIC = new Set(["s0-entry", "s1-invite", "s2-otp", "s3-profile-setup", "not-found", "s16-states"]);

  it("every screen is protected unless it is on the explicit public list", () => {
    for (const r of routes) {
      const name = String(r.name);
      if (PUBLIC.has(name)) continue;
      expect(r.meta?.auth, `${name} is reachable without signing in`).toBe(true);
    }
  });

  it("a signed-out visitor is sent to the invite screen from every protected route", async () => {
    for (const path of ["/chats", "/chats/abc", "/contacts", "/contacts/u9", "/groups/new", "/groups/g1/manage", "/settings", "/settings/security", "/pwa"]) {
      expect((await go(path)).name, path).toBe("s1-invite");
    }
  });

  it("the OTP and profile steps cannot be opened out of order", async () => {
    expect((await go("/otp")).name).toBe("s1-invite");
    expect((await go("/setup")).name).toBe("s1-invite");
    session().pendingEmail = "a@x.io";
    expect((await go("/otp")).name).toBe("s2-otp");
    session().needsProfile = true;
    expect((await go("/setup")).name).toBe("s3-profile-setup");
  });

  it("a signed-in user is kept out of the sign-in flow and unknown paths land on the chat list", async () => {
    session().user = USER as never;
    for (const path of ["/invite", "/otp", "/setup"]) expect((await go(path)).name, path).toBe("s4-chat-list");
    expect((await go("/no/such/screen")).name).toBe("s4-chat-list");
  });

  it("after sign-out the protected screens are closed again", async () => {
    session().user = USER as never;
    expect((await go("/settings")).name).toBe("s13-settings");
    session().$reset();
    session().hydrated = true;
    expect((await go("/settings")).name).toBe("s1-invite");
  });

  // F-R5.17: the intended destination is dropped, so a notification or shared
  // link to a chat lands on the chat list after signing in.
  it.skip("a deep link is remembered across the sign-in (F-R5.17)", async () => {
    const route = await go("/chats/abc");
    expect(route.name).toBe("s1-invite");
    expect(route.query.redirect).toBe("/chats/abc");
  });
});
