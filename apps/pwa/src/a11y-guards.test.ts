// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// R5.3 guards: accessible names, touch targets and dialog focus.

import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";

import ConfirmDialog from "./components/ConfirmDialog.vue";
import ReportDialog from "./components/ReportDialog.vue";

const sfc = import.meta.glob("./**/*.vue", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const template = (src: string) => src.slice(src.indexOf("<template"));

describe("template scanners", () => {
  it("scans the components it guards", () => {
    expect(Object.keys(sfc).length).toBeGreaterThan(30);
  });

  it("every <img> has an alt", () => {
    for (const [path, src] of Object.entries(sfc)) {
      for (const m of template(src).matchAll(/<img\b[^>]*>/gs)) {
        expect(/\balt\b|:alt/.test(m[0]), `${path}: ${m[0].slice(0, 60)}`).toBe(true);
      }
    }
  });

  it("every icon-only <button> has an aria-label", () => {
    for (const [path, src] of Object.entries(sfc)) {
      for (const m of template(src).matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)) {
        const text = m[2]!.replace(/<[^>]*>/g, "").replace(/\s+/g, "");
        if (text) continue;
        expect(/aria-label|aria-labelledby/.test(m[1]!), `${path}: icon button ${m[1]!.slice(0, 60)}`).toBe(true);
      }
    }
  });

  it("no button is smaller than the 44 px touch target", () => {
    for (const [path, src] of Object.entries(sfc)) {
      for (const m of template(src).matchAll(/<button\b[^>]*class="([^"]*)"/gs)) {
        const sizes = [...m[1]!.matchAll(/\b(?:size|h)-(\d+)\b/g)].map((x) => Number(x[1]));
        if (!sizes.length || /min-h-1[12]/.test(m[1]!)) continue;
        expect(Math.min(...sizes) >= 11, `${path}: ${m[1]!.slice(0, 60)}`).toBe(true);
      }
    }
  });

  // inputs that only have a placeholder as their name; the list is the known
  // debt (F-R5.10, F-R5.11): it may shrink, never grow
  const UNNAMED = ["components/OtpInput.vue", "components/chat/ChatSearch.vue", "components/chat/Composer.vue", "views/S9aGroupManage.vue"];
  function unnamedInputs(): string[] {
    const out: string[] = [];
    for (const [path, src] of Object.entries(sfc)) {
      const t = template(src);
      for (const m of t.matchAll(/<(?:input|textarea|select)\b([^]*?)\/?>(?!\s*=)/g)) {
        if (/type="(?:hidden|file)"/.test(m[1]!)) continue;
        if (/aria-label|aria-labelledby|\bid=/.test(m[1]!)) continue;
        const before = t.slice(0, m.index);
        if (before.lastIndexOf("<label") > before.lastIndexOf("</label>")) continue;
        out.push(path.replace("./", ""));
      }
    }
    return [...new Set(out)].sort();
  }

  it("the set of inputs without an accessible name does not grow", () => {
    for (const p of unnamedInputs()) expect(UNNAMED, `new unnamed input in ${p}`).toContain(p);
  });

  // F-R5.10 / F-R5.11
  it.skip("every input has an accessible name, not just a placeholder (F-R5.10, F-R5.11)", () => {
    expect(unnamedInputs()).toEqual([]);
  });
});

describe("dialog focus", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("the destructive confirm dialog takes focus and Escape cancels it", async () => {
    const w = mount(ConfirmDialog, { props: { title: "Delete?" }, attachTo: document.body });
    await nextTick();
    await new Promise((r) => setTimeout(r, 30));
    expect(document.querySelector('[data-testid="confirm-dialog"]')!.contains(document.activeElement)).toBe(true);
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(w.emitted("cancel")).toBeTruthy();
  });

  // F-R5.12: the report dialog is hand-made (role=dialog, document Escape), it
  // does not move focus into itself, so a keyboard user stays behind the modal.
  it.skip("the report dialog takes focus when it opens (F-R5.12)", async () => {
    mount(ReportDialog, {
      props: { userId: "u1", name: "Nina" },
      global: { plugins: [createPinia()] },
      attachTo: document.body,
    });
    await nextTick();
    await new Promise((r) => setTimeout(r, 30));
    expect(document.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
  });
});

describe("chat screen semantics", () => {
  const chat = () => template(sfc["./views/S5ChatView.vue"]!);

  // F-R5.13: message actions open on right-click or a long press only, so a
  // keyboard or screen-reader user has no way to reply, edit, delete or pin.
  it.skip("a message can be focused and its menu opened from the keyboard (F-R5.13)", () => {
    const bubble = /<[^>]*@contextmenu[^>]*>/s.exec(chat())![0];
    expect(/tabindex/.test(bubble) && /@keydown/.test(bubble)).toBe(true);
  });

  // F-R5.14: neither the action-error strip nor the message list is announced.
  it.skip("errors and incoming messages are announced to screen readers (F-R5.14)", () => {
    const strip = /<div[^>]*data-testid="action-error"[^>]*>/s.exec(chat())![0];
    expect(/role="alert"|aria-live/.test(strip)).toBe(true);
    const list = /<div[^>]*data-testid="msg-scroll"[^>]*>/s.exec(chat())![0];
    expect(/role="log"|aria-live/.test(list)).toBe(true);
  });
});

