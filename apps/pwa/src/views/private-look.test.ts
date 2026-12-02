// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// S4: the private layer reads as its own place. Private bubbles clearly differ
// from public ones (BUG-17), the background is split at the divider with the
// public part dimmed and the private part in focus (BUG-18), and a closed
// view-once message shows a red flame (BUG-20).

import { mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { bindApiClient, useChatsStore, useSessionStore } from "@openglass/core";
import { createMockNodeApiClient } from "@openglass/core/api/mock/node";

import { pinia } from "../pinia";
import { createAppRouter } from "../router";

const DIRECT = "c0000000-0000-4000-8000-000000000001";
const ctx = createMockNodeApiClient({ mode: "mock", baseUrl: "/api/v1", wsUrl: "/api/v1/ws" });
bindApiClient(ctx.api);
const router = createAppRouter(createMemoryHistory());

const messages = [
  { id: "m1", fromMe: true, text: "mine", ts: 1, viewOnce: false, read: false },
  { id: "m2", fromMe: false, text: "theirs", ts: 2, viewOnce: false, read: false },
  { id: "m3", fromMe: false, text: "", ts: 3, viewOnce: true, read: false },
];
const live = {
  sessionId: "ps-1", peerId: "peer", status: "verified", sas: null, messages,
  ttlEndsAt: null, peerOfflineUntil: null, canSend: true,
};
const remote = new Proxy(
  {},
  {
    get: (_t, key: string) => (...args: unknown[]) => {
      const cb = args.find((a) => typeof a === "function") as ((v: unknown) => void) | undefined;
      if (key === "watchSession") cb?.(live);
      if (key === "watchVerification")
        cb?.({ peerId: args[0], state: "verified", fingerprint: null, devices: [] });
      if (key === "watchRelayState") cb?.("online");
      if (key === "watchInvites")
        cb?.({ incoming: [], outgoing: [], missed: [], declined: [], ended: [] });
      if (key === "watchActiveSessions") cb?.([live]);
      return key.startsWith("watch") ? () => undefined : Promise.resolve();
    },
  },
);

beforeAll(async () => {
  vi.stubEnv("VITE_PRIVATE_MODULE", "1");
  localStorage.clear();
  const session = useSessionStore(pinia);
  await session.requestOtp("jojou@openglass.demo");
  await session.verifyOtp("123456", "vitest");
});
afterAll(() => {
  useChatsStore(pinia).disconnectRealtime();
  ctx.server.close();
  vi.unstubAllEnvs();
});

async function mountLive() {
  const { default: S5ChatView } = await import("./S5ChatView.vue");
  await router.push({ name: "s5-chat-view", params: { chatId: DIRECT } });
  const w = mount(S5ChatView, { global: { plugins: [router, pinia], provide: { "og.private": remote } } });
  // the bubbles are an async (private-chunk) component
  await vi.waitFor(() => expect(w.findAll('[data-testid="priv-bubble"]')).toHaveLength(3));
  return w;
}

describe("private look", () => {
  it("private bubbles are visibly their own kind and carry the mask", async () => {
    const w = await mountLive();
    const bubbles = w.findAll('[data-testid="priv-bubble"]');
    expect(bubbles).toHaveLength(3);
    for (const b of bubbles) {
      expect(b.classes()).toContain("pv-bubble");
      expect(b.find(".lucide-venetian-mask").exists()).toBe(true);
      expect(b.find("svg rect").exists()).toBe(false); // no lock glyph left
    }
    w.unmount();
  });

  it("the background is split: public part dimmed, private part patterned and in focus", async () => {
    const w = await mountLive();
    expect(w.get('[data-testid="public-segment"]').classes()).toContain("pv-dim");
    expect(w.get('[data-testid="private-segment"]').classes()).toEqual(
      expect.arrayContaining(["pv-pattern", "pv-focus"]),
    );
    // the pattern is not painted behind the whole chat any more
    expect(w.get("main").classes()).toContain("private-mode");
    expect(w.get("main").classes()).not.toContain("pv-pattern");
    w.unmount();
  });

  it("a closed view-once message shows a red flame", async () => {
    const w = await mountLive();
    const locked = w.get('[data-testid="viewonce-locked"]');
    const flame = locked.get(".lucide-flame");
    expect(flame.classes()).toContain("text-danger");
    w.unmount();
  });
});
