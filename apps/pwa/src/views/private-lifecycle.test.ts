// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// S3: a live private session is restored when the chat is opened again
// (BUG-23), ending it with the switch asks first (BUG-16, 22), and a view-once
// message stays closed until the reader taps it (BUG-15).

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

const burn = vi.fn();
const openViewOnce = vi.fn();
const purgeRead = vi.fn();
let messages: Record<string, unknown>[] = [];

const liveSession = () => ({
  sessionId: "ps-1",
  peerId: "peer",
  status: "verified",
  sas: null,
  messages,
  ttlEndsAt: null,
  peerOfflineUntil: null,
  canSend: true,
});

// a private remote that is verified and has a live session with the peer
const remote = new Proxy(
  {},
  {
    get: (_t, key: string) => (...args: unknown[]) => {
      if (key === "burn") return burn(...args);
      if (key === "openViewOnce") return openViewOnce(...args);
      if (key === "purgeRead") return purgeRead(...args);
      const cb = args.find((a) => typeof a === "function") as ((v: unknown) => void) | undefined;
      if (key === "watchSession") cb?.(liveSession());
      if (key === "watchVerification")
        cb?.({ peerId: args[0], state: "verified", fingerprint: null, devices: [] });
      if (key === "watchRelayState") cb?.("online");
      if (key === "watchInvites")
        cb?.({ incoming: [], outgoing: [], missed: [], declined: [], ended: [] });
      if (key === "watchActiveSessions") cb?.([liveSession()]);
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
  burn.mockClear();
  openViewOnce.mockClear();
  purgeRead.mockClear();
  messages = [];
});
afterAll(() => {
  useChatsStore(pinia).disconnectRealtime();
  ctx.server.close();
  vi.unstubAllEnvs();
});

describe("live private session on re-entry (BUG-23)", () => {
  it("opens straight into the private layer, not the public one with a banner", async () => {
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-layer"]').exists()).toBe(true));
    expect(w.find('[data-testid="priv-scroll"]').exists()).toBe(true);
    w.unmount();
  });
});

describe("ending a live session with the switch (BUG-16, 22)", () => {
  it("asks first in a modal, and only the confirmation burns it", async () => {
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-layer"]').exists()).toBe(true));
    await w.get('[data-testid="private-toggle"]').trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="confirm-dialog"]').exists()).toBe(true));
    expect(burn).not.toHaveBeenCalled();
    await w.get('[data-testid="confirm-action"]').trigger("click");
    await vi.waitFor(() => expect(burn).toHaveBeenCalledWith("ps-1"));
    w.unmount();
  });

  it("cancel keeps the session", async () => {
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="private-layer"]').exists()).toBe(true));
    await w.get('[data-testid="private-toggle"]').trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="confirm-dialog"]').exists()).toBe(true));
    const cancel = w.findAll('[data-testid="confirm-dialog"] button').find((b) => b.text() === "cancel")!;
    await cancel.trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="confirm-dialog"]').exists()).toBe(false));
    expect(burn).not.toHaveBeenCalled();
    expect(w.find('[data-testid="private-layer"]').exists()).toBe(true);
    w.unmount();
  });

  it("Burn session uses the same modal", async () => {
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="burn-btn"]').exists()).toBe(true));
    await w.get('[data-testid="burn-btn"]').trigger("click");
    await vi.waitFor(() => expect(w.find('[data-testid="confirm-dialog"]').exists()).toBe(true));
    w.unmount();
  });
});

describe("view-once stays closed until tapped (BUG-15)", () => {
  const secret = { id: "m1", fromMe: false, text: "", ts: 1, viewOnce: true, read: false };

  it("shows a closed placeholder and opens only on the reader's tap", async () => {
    messages = [secret];
    const w = await mountChat();
    await vi.waitFor(() => expect(w.find('[data-testid="viewonce-locked"]').exists()).toBe(true));
    expect(openViewOnce).not.toHaveBeenCalled();
    await w.get('[data-testid="viewonce-locked"]').trigger("click");
    expect(openViewOnce).toHaveBeenCalledWith("ps-1", "m1");
    w.unmount();
  });

  it("an opened message shows its text with a close button that purges it", async () => {
    messages = [{ ...secret, text: "now you see it", read: true }];
    const w = await mountChat();
    await vi.waitFor(() => expect(w.text()).toContain("now you see it"));
    expect(w.find('[data-testid="viewonce-locked"]').exists()).toBe(false);
    await w.get('[data-testid="viewonce-close"]').trigger("click");
    expect(purgeRead).toHaveBeenCalledWith("ps-1");
    w.unmount();
  });
});
