// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// BUG-8: ?verify=1 opens the device ritual once. It must not stay in the URL,
// otherwise Back from the chat lands on the verification screen again.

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

// a private remote that accepts every call and reports "not verified"
const remote = new Proxy(
  {},
  {
    get: (_t, key: string) => (...args: unknown[]) => {
      const cb = args.find((a) => typeof a === "function") as ((v: unknown) => void) | undefined;
      if (key === "watchVerification")
        cb?.({ peerId: args[0], state: "unverified", fingerprint: null, devices: [] });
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

describe("?verify=1 deep link", () => {
  it("opens the ritual and then leaves the URL clean", async () => {
    const { default: S5ChatView } = await import("./S5ChatView.vue");
    await router.push({ name: "s5-chat-view", params: { chatId: DIRECT }, query: { verify: "1" } });
    const w = mount(S5ChatView, {
      global: { plugins: [router, pinia], provide: { "og.private": remote } },
    });
    await vi.waitFor(() =>
      expect(w.find('[data-testid="device-verification"]').exists()).toBe(true),
    );
    await vi.waitFor(() => expect(router.currentRoute.value.query.verify).toBeUndefined());
    expect(router.currentRoute.value.name).toBe("s5-chat-view");
    w.unmount();
  });
});
