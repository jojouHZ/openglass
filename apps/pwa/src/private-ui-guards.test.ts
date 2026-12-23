// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// R5.5 guards for the private layer's UI contract and its bundle isolation.

import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";

import { PRIVATE_REMOTE_KEY } from "@openglass/core";

import PrivateBubble from "./components/private/PrivateBubble.vue";
import PrivateSwitch from "./components/private/PrivateSwitch.vue";

const sfc = import.meta.glob(["./**/*.vue", "./**/*.ts", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const outsidePrivate = Object.entries(sfc).filter(([p]) => !p.startsWith("./components/private/") && !p.startsWith("./private/"));

describe("private code stays out of the MVP bundle graph", () => {
  it("scans the sources it guards", () => {
    expect(outsidePrivate.length).toBeGreaterThan(40);
  });

  it("only S5ChatView reaches the private components, and only through flag-gated dynamic imports", () => {
    for (const [path, src] of outsidePrivate) {
      const hits = [...src.matchAll(/^.*components\/private\/.*$/gm)].map((m) => m[0]);
      if (!hits.length) continue;
      expect(path, `${path} imports private components`).toBe("./views/S5ChatView.vue");
      const gated = src.match(/privateEnabled\s*\n?\s*\?\s*defineAsyncComponent/g) ?? [];
      expect(gated.length, "every private import is gated by privateEnabled").toBe(hits.length);
      for (const h of hits) expect(h, "no static import").toMatch(/\(\)\s*=>\s*import\(/);
    }
  });

  it("the private stylesheet is imported only by private components", () => {
    for (const [path, src] of outsidePrivate) {
      expect(/private\.css/.test(src.replace(/\/\*[\s\S]*?\*\//g, "")), `${path} pulls private.css`).toBe(false);
    }
  });

  it("the flag gates the boot of the private remote too", () => {
    const main = sfc["./main.ts"]!;
    expect(main).toMatch(/VITE_PRIVATE_MODULE === "1"/);
    expect(main).toMatch(/await import\("\.\/privateBoot"\)/);
  });

  it("offers no user switch for the private cues (fixed look, by owner decision)", () => {
    for (const [path, src] of Object.entries(sfc)) {
      if (!path.startsWith("./components/private/") && !path.startsWith("./views/S13")) continue;
      expect(/pattern/i.test(src), `${path} mentions a pattern setting`).toBe(false);
    }
  });
});

const remoteStub = () => ({ openViewOnce: vi.fn(), purgeRead: vi.fn() });
const msg = (over: Record<string, unknown>) => ({ id: "m1", fromMe: false, text: "SECRET-BODY", ts: 1, viewOnce: false, read: false, ...over });
const mountBubble = (message: ReturnType<typeof msg>, remote = remoteStub()) =>
  ({ remote, w: mount(PrivateBubble, { props: { message: message as never, sessionId: "s1" }, global: { provide: { [PRIVATE_REMOTE_KEY]: remote } } }) });

describe("private bubble and switch", () => {
  it("every private bubble carries the mask glyph", () => {
    expect(mountBubble(msg({})).w.find("svg").exists()).toBe(true);
    expect(mountBubble(msg({ fromMe: true })).w.find("svg").exists()).toBe(true);
  });

  it("an unopened view-once message is a closed placeholder that opens on tap", async () => {
    const { w, remote } = mountBubble(msg({ viewOnce: true, text: "" }));
    expect(w.text()).not.toContain("SECRET-BODY");
    expect(w.find('[data-testid="viewonce-locked"]').text()).toContain("tap to open");
    await w.find('[data-testid="viewonce-locked"]').trigger("click");
    expect(remote.openViewOnce).toHaveBeenCalledWith("s1", "m1");
  });

  it("an opened view-once message shows its text with a close action that purges", async () => {
    const { w, remote } = mountBubble(msg({ viewOnce: true, read: true }));
    expect(w.text()).toContain("SECRET-BODY");
    await w.find('[data-testid="viewonce-close"]').trigger("click");
    expect(remote.purgeRead).toHaveBeenCalledWith("s1");
  });

  it("the switch shows a lock until the device is verified, a mask after", () => {
    const labels = { locked: "verify device", ready: "switch to private layer", active: "switch to public layer" } as const;
    for (const state of ["locked", "ready", "active"] as const) {
      const w = mount(PrivateSwitch, { props: { state } });
      expect(w.get('[data-testid="private-toggle"]').attributes("aria-label")).toBe(labels[state]);
    }
  });
});
