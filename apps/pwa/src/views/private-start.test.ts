// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// S4: starting private mode is one action. The switch shows a lock while the
// device is unverified (a tap explains, then verifies) and a mask once it is;
// tapping the mask opens the start sheet, and the private look appears only
// when an invite or a session exists (BUG-12, 13, 14, 19).

import { mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { bindApiClient, useChatsStore, useSessionStore } from "@openglass/core";
import { createMockNodeApiClient } from "@openglass/core/api/mock/node";

import { pinia } from "../pinia";
import { createAppRouter } from "../router";

const DIRECT = "c0000000-0000-4000-8000-000000000001";

const ctx = createMockNodeApiClient({ mode: "mock", baseUrl: "/api/v1", wsUrl: "/api/v1/ws" });
bindApiClient(ctx.api);
const router = createAppRouter(createMemoryHistory());

const calls = { startInvite: vi.fn(), cancelInvite: vi.fn(), burn: vi.fn(), startVerification: vi.fn() };
const world = {
  verification: "verified" as "verified" | "unverified",
  session: null as null | Record<string, unknown>,
  outgoing: [] as string[],
};

const remote = new Proxy(
  {},
  {
    get: (_t, key: string) => (...args: unknown[]) => {
      if (key in calls) return (calls as Record<string, (...a: unknown[]) => unknown>)[key](...args);
      const cb = args.find((a) => typeof a === "function") as ((v: unknown) => void) | undefined;
      if (key === "watchSession") cb?.(world.session);
      if (key === "watchVerification")
        cb?.({ peerId: args[0], state: world.verification, fingerprint: null, devices: [] });
      if (key === "watchRelayState") cb?.("online");
      if (key === "watchInvites")
        cb?.({ incoming: [], outgoing: world.outgoing, missed: [], declined: [], ended: [] });
      if (key === "watchActiveSessions") cb?.(world.session ? [world.session] : []);
      return key.startsWith("watch") ? () => undefined : Promise.resolve();
    },
  },
);

async function mountChat() {
  const { default: S5ChatView } = await import("./S5ChatView.vue");
  await router.push({ name: "s5-chat-view", params: { chatId: DIRECT } });
  return mount(S5ChatView, {
    global: { plugins: [router, pinia], provide: { "og.private": remote } },
  });
}

beforeAll(async () => {
  vi.stubEnv("VITE_PRIVATE_MODULE", "1");
  localStorage.clear();
  const session = useSessionStore(pinia);
  await session.requestOtp("jojou@openglass.demo");
  await session.verifyOtp("123456", "vitest");
});
beforeEach(() => {
  Object.values(calls).forEach((f) => f.mockClear());
  world.verification = "verified";
  world.session = null;
  world.outgoing = [];
});
afterAll(() => {
  useChatsStore(pinia).disconnectRealtime();
  ctx.server.close();
  vi.unstubAllEnvs();
});

const toggle = (w: ReturnType<typeof mount>) => w.get('[data-testid="private-toggle"]');

describe("the private switch", () => {
  it("shows a lock while the device is unverified, and a tap explains before verifying", async () => {
    world.verification = "unverified";
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-toggle"]').exists()).toBe(true));
    expect(toggle(w).find(".lucide-lock").exists()).toBe(true);
    await toggle(w).trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="confirm-dialog"]').text()).toContain("locked"));
    expect(w.find('[data-testid="device-verification"]').exists()).toBe(false);
    await w.get('[data-testid="confirm-action"]').trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="device-verification"]').exists()).toBe(true));
    w.unmount();
  });

  it("shows the mask once verified; one tap opens the start sheet and nothing changes look yet", async () => {
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-toggle"]').exists()).toBe(true));
    expect(toggle(w).find(".lucide-venetian-mask").exists()).toBe(true);
    await toggle(w).trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="private-sheet"]').exists()).toBe(true));
    // no private look before an invite exists
    expect(w.find(".private-mode").exists()).toBe(false);
    expect(w.find('[data-testid="private-layer"]').exists()).toBe(false);
    w.unmount();
  });

  it("starting from the sheet sends the invite and only then turns the private look on", async () => {
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-toggle"]').exists()).toBe(true));
    await toggle(w).trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="sheet-start"]').exists()).toBe(true));
    await w.get('[data-testid="sheet-start"]').trigger("click");
    await vi.waitFor(() => expect(calls.startInvite).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(w.find('[data-testid="private-layer"]').exists()).toBe(true));
    expect(w.find(".private-mode").exists()).toBe(true);
    w.unmount();
  });

  it("the start sheet no longer offers a background switch", async () => {
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-toggle"]').exists()).toBe(true));
    await toggle(w).trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="private-sheet"]').exists()).toBe(true));
    expect(w.find('[data-testid="opt-pattern"]').exists()).toBe(false);
    expect(w.find('[data-testid="opt-strict"]').exists()).toBe(true);
    w.unmount();
  });
});

describe("leaving and the verified view", () => {
  it("a waiting invite has a visible Cancel that also leaves the private look", async () => {
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-toggle"]').exists()).toBe(true));
    await toggle(w).trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="sheet-start"]').exists()).toBe(true));
    const peerId = useChatsStore(pinia).chats.find((c) => c.id === DIRECT)!.peer!.id;
    world.outgoing = [peerId];
    await w.get('[data-testid="sheet-start"]').trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="invite-waiting"]').exists()).toBe(true));
    await w.get('[data-testid="invite-cancel"]').trigger("click");
    expect(calls.cancelInvite).toHaveBeenCalledWith(peerId);
    await vi.waitFor(() => expect(w.find('[data-testid="private-layer"]').exists()).toBe(false));
    expect(w.find(".private-mode").exists()).toBe(false);
    w.unmount();
  });

  it("a verified private view never shows 'Verify device'", async () => {
    world.session = {
      sessionId: "ps-1", peerId: "peer", status: "verified", sas: null, messages: [],
      ttlEndsAt: null, peerOfflineUntil: null, canSend: true,
    };
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-layer"]').exists()).toBe(true));
    expect(w.find('[data-testid="reverify-device"]').exists()).toBe(false);
    w.unmount();
  });
});
