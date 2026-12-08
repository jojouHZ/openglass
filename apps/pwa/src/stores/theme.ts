// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Colour mode: Light / Dark / System. The preference is the only thing
// stored (no secrets); the resolved mode is the `dark` class on <html> plus
// the browser's `theme-color`. public/theme-init.js applies the same state
// before first paint — keep the key and colours in sync.

import { defineStore } from "pinia";

export type ThemePref = "light" | "dark" | "system";

export const THEME_KEY = "og.theme";
export const THEME_COLORS = { light: "#f8fafc", dark: "#0b1220" } as const;

const isPref = (v: unknown): v is ThemePref => v === "light" || v === "dark" || v === "system";

function readPref(key = THEME_KEY): ThemePref {
  try {
    const v = localStorage.getItem(key);
    return isPref(v) ? v : "system";
  } catch {
    return "system";
  }
}

const userKey = (id: string) => `${THEME_KEY}.${id}`;

const systemDark = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

export const useThemeStore = defineStore("theme", {
  state: () => ({ pref: readPref() as ThemePref, systemIsDark: systemDark(), userId: null as string | null }),
  getters: {
    resolved: (s): "light" | "dark" =>
      s.pref === "system" ? (s.systemIsDark ? "dark" : "light") : s.pref,
  },
  actions: {
    /** Apply the current state to the document (idempotent). */
    apply() {
      const dark = this.resolved === "dark";
      document.documentElement.classList.toggle("dark", dark);
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", THEME_COLORS[this.resolved]);
    },
    /** The signed-in user owns the choice on this device: their own saved
     *  mode (default: system), never the previous user's. Signing out keeps
     *  the current look until someone else signs in. */
    bindUser(id: string | null) {
      this.userId = id;
      if (!id) return;
      this.pref = readPref(userKey(id));
      try {
        localStorage.setItem(THEME_KEY, this.pref); // first-paint mirror
      } catch {
        /* storage blocked */
      }
      this.apply();
    },
    set(pref: ThemePref) {
      this.pref = pref;
      try {
        localStorage.setItem(THEME_KEY, pref); // first-paint mirror (theme-init.js)
        if (this.userId) localStorage.setItem(userKey(this.userId), pref);
      } catch {
        /* storage blocked — the choice lasts for this session */
      }
      this.apply();
    },
    /** Call once at boot: apply, and follow the OS while on "system". */
    init() {
      this.apply();
      if (typeof matchMedia !== "function") return;
      matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
        this.systemIsDark = e.matches;
        if (this.pref === "system") this.apply();
      });
    },
  },
});
