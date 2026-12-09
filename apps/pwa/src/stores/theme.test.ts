// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { THEME_COLORS, THEME_KEY, useThemeStore } from "./theme";

function mockSystem(dark: boolean) {
  const listeners: Array<(e: { matches: boolean }) => void> = [];
  vi.stubGlobal("matchMedia", () => ({
    matches: dark,
    addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.push(fn),
  }));
  return (matches: boolean) => listeners.forEach((l) => l({ matches }));
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
  document.head.innerHTML = '<meta name="theme-color" content="#f8fafc">';
  setActivePinia(createPinia());
});

const meta = () => document.querySelector('meta[name="theme-color"]')!.getAttribute("content");

describe("theme store", () => {
  it("defaults to the system mode and follows it", () => {
    mockSystem(true);
    const t = useThemeStore();
    expect(t.pref).toBe("system");
    t.apply();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(meta()).toBe(THEME_COLORS.dark);
  });

  it("an explicit choice beats the system and is persisted", () => {
    mockSystem(true);
    const t = useThemeStore();
    t.set("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(meta()).toBe(THEME_COLORS.light);
    expect(localStorage.getItem(THEME_KEY)).toBe("light");
    t.set("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("restores the saved preference and ignores garbage", () => {
    mockSystem(false);
    localStorage.setItem(THEME_KEY, "dark");
    expect(useThemeStore().pref).toBe("dark");
    setActivePinia(createPinia());
    localStorage.setItem(THEME_KEY, "<script>");
    expect(useThemeStore().pref).toBe("system");
  });

  it("live OS changes re-apply only while on 'system'", () => {
    const flip = mockSystem(false);
    const t = useThemeStore();
    t.init();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    flip(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    t.set("light");
    flip(false);
    flip(true);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("keeps working when storage is blocked", () => {
    mockSystem(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const t = useThemeStore();
    expect(() => t.set("dark")).not.toThrow();
    expect(t.resolved).toBe("dark");
    vi.restoreAllMocks();
  });
});

// UX-3: the colour mode belongs to the signed-in user on this device, so a
// second person signing in on the same browser does not inherit the first
// person's choice
describe("theme per user", () => {
  it("each user keeps their own mode on one browser", () => {
    mockSystem(false);
    const t = useThemeStore();
    t.bindUser("alice");
    t.set("light");
    t.bindUser("bob");
    expect(t.pref).toBe("system");
    t.set("dark");
    t.bindUser("alice");
    expect(t.pref).toBe("light");
    t.bindUser("bob");
    expect(t.pref).toBe("dark");
    expect(localStorage.getItem(`${THEME_KEY}.alice`)).toBe("light");
    expect(localStorage.getItem(`${THEME_KEY}.bob`)).toBe("dark");
  });

  it("the plain key still mirrors the last applied mode for the first paint", () => {
    mockSystem(false);
    const t = useThemeStore();
    t.bindUser("alice");
    t.set("dark");
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("a user with no saved choice follows the system, not the previous user", () => {
    mockSystem(false);
    localStorage.setItem(THEME_KEY, "dark"); // left behind by someone else
    const t = useThemeStore();
    t.bindUser("carol");
    expect(t.pref).toBe("system");
  });

  it("ignores a garbage per-user value and applies the result", () => {
    mockSystem(false);
    localStorage.setItem(`${THEME_KEY}.dave`, "<script>");
    const t = useThemeStore();
    t.bindUser("dave");
    expect(t.pref).toBe("system");
    localStorage.setItem(`${THEME_KEY}.erin`, "dark");
    t.bindUser("erin");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("signing out keeps the current look until someone else signs in", () => {
    mockSystem(false);
    const t = useThemeStore();
    t.bindUser("alice");
    t.set("dark");
    t.bindUser(null);
    expect(t.pref).toBe("dark");
  });
});

