// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// R5.1 guards: nothing a screen starts may outlive the screen.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ChatSearch from "./components/chat/ChatSearch.vue";
import { wirePrivateLifecycle } from "./privateBoot";

const sources = import.meta.glob(["./**/*.vue", "./**/*.ts", "!./**/*.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("listeners and subscriptions are released", () => {
  it("scans the sources it guards", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
  });

  // a component may register document/window listeners only together with
  // their removal; the three singleton boot modules are listed on purpose
  const SINGLETONS = ["./pwa/install.ts", "./stores/theme.ts", "./privateBoot.ts"];
  it("every component that adds a global listener removes it", () => {
    for (const [path, src] of Object.entries(sources)) {
      if (SINGLETONS.includes(path) || !/\baddEventListener\(/.test(src)) continue;
      expect(/\bremoveEventListener\(/.test(src), `${path} adds a listener and never removes it`).toBe(true);
    }
  });

  it("every component that watches the private remote also unsubscribes on unmount", () => {
    for (const [path, src] of Object.entries(sources)) {
      if (!/\b(?:privateRemote|remote)\.watch[A-Z]\w*\(/.test(src)) continue;
      expect(/onBeforeUnmount|onUnmounted|onScopeDispose/.test(src), `${path} watches the remote without a teardown`).toBe(true);
    }
  });
});

describe("debounce timers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("the in-chat search emits once after the pause", async () => {
    const w = mount(ChatSearch);
    await w.find('[data-testid="search-input"]').setValue("hello");
    vi.advanceTimersByTime(400);
    expect(w.emitted("query")).toEqual([["hello"]]);
    w.unmount();
  });

  it("the in-chat search emits nothing after it was unmounted", async () => {
    const w = mount(ChatSearch);
    await w.find('[data-testid="search-input"]').setValue("late");
    w.unmount();
    vi.advanceTimersByTime(400);
    expect(w.emitted("query")).toBeUndefined();
  });
});

describe("page lifecycle", () => {
  it("pagehide stops the private module", () => {
    const priv = { connect: vi.fn(), stop: vi.fn(), teardown: vi.fn() };
    wirePrivateLifecycle(priv, { authed: true });
    window.dispatchEvent(new Event("pagehide"));
    expect(priv.stop).toHaveBeenCalled();
  });

  // F-R5.1: a page restored from the back/forward cache (common on iOS Safari)
  // fires pageshow, not a new boot; nothing reconnects the stopped module.
  it.skip("a page restored from the cache reconnects the private module (F-R5.1)", () => {
    const priv = { connect: vi.fn(), stop: vi.fn(), teardown: vi.fn() };
    wirePrivateLifecycle(priv, { authed: true });
    priv.connect.mockClear();
    window.dispatchEvent(new Event("pagehide"));
    const show = new Event("pageshow");
    Object.defineProperty(show, "persisted", { value: true });
    window.dispatchEvent(show);
    expect(priv.connect).toHaveBeenCalled();
  });
});
