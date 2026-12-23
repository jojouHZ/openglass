// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";

import caddyfile from "../../../deploy/Caddyfile?raw";
import indexHtml from "../index.html?raw";
import manifestRaw from "../public/manifest.webmanifest?raw";
import sw from "../public/sw.js?raw";

// R5.7 guards for the installable shell: manifest, service worker, page head
// and the headers the deployment puts on them.

const manifest = JSON.parse(manifestRaw) as {
  name: string; short_name: string; start_url: string; scope: string; display: string;
  theme_color: string; background_color: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
};
const iconFiles = Object.keys(import.meta.glob("../public/icons/*.png", { query: "?url", eager: true }));

describe("web app manifest", () => {
  it("meets the install criteria", () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    const sizes = manifest.icons.map((i) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
  });

  it("every declared icon exists", () => {
    for (const icon of manifest.icons) {
      expect(iconFiles.some((f) => f.endsWith(icon.src.replace("/icons/", "/icons/"))), icon.src).toBe(true);
    }
  });
});

describe("page head", () => {
  it("is a mobile, notch-safe, installable page", () => {
    expect(indexHtml).toMatch(/viewport-fit=cover/);
    expect(indexHtml).toMatch(/<meta name="theme-color"/);
    expect(indexHtml).toMatch(/<link rel="manifest" href="\/manifest\.webmanifest"/);
    expect(indexHtml).toMatch(/<html lang="en"/);
  });

  // F-R5.26: without an apple-touch-icon iOS builds the home-screen icon from a
  // screenshot of the page; the standalone meta tags are missing too.
  it.skip("declares the iOS home-screen icon and standalone mode (F-R5.26)", () => {
    expect(indexHtml).toMatch(/<link rel="apple-touch-icon"/);
    expect(indexHtml).toMatch(/apple-mobile-web-app-capable|mobile-web-app-capable/);
  });
});

describe("service worker", () => {
  it("never touches the API and only handles same-origin GET requests", () => {
    expect(sw).toMatch(/event\.request\.method !== "GET" \|\| url\.origin !== self\.location\.origin\) return/);
    const apiGuard = sw.indexOf('url.pathname.startsWith("/api/")) return');
    const firstRespond = sw.indexOf("respondWith");
    expect(apiGuard).toBeGreaterThan(0);
    expect(apiGuard).toBeLessThan(firstRespond);
  });

  it("caches only the shell, the pre-paint script and static assets", () => {
    for (const m of sw.matchAll(/cache\.put\(([^,]+),/g)) {
      expect(["\"/\"", "\"/theme-init.js\"", "event.request"]).toContain(m[1]!.trim());
    }
    expect(sw).toMatch(/startsWith\("\/assets\/"\) \|\| url\.pathname\.startsWith\("\/icons\/"\)/);
  });

  it("takes over immediately and drops caches of older versions", () => {
    expect(sw).toMatch(/skipWaiting\(\)/);
    expect(sw).toMatch(/clients\.claim\(\)/);
    expect(sw).toMatch(/caches\.delete\(k\)/);
  });

  // F-R5.27: the cache name is a constant and sw.js does not change between
  // releases, so the activate-time cleanup never runs again: every release's
  // hashed assets stay in the cache forever.
  it.skip("ties the cache to the build so old assets are dropped on update (F-R5.27)", () => {
    expect(sw).toMatch(/__BUILD_ID__|BUILD_HASH|__VERSION__/);
  });
});

describe("deployment headers (deploy/Caddyfile)", () => {
  it("serves the shell uncached and hashed assets as immutable", () => {
    expect(caddyfile).toMatch(/@shell path \/ \/index\.html \/sw\.js \/theme-init\.js \/manifest\.webmanifest/);
    expect(caddyfile).toMatch(/header @shell Cache-Control "no-cache"/);
    expect(caddyfile).toMatch(/Cache-Control "public, max-age=31536000, immutable"/);
  });

  it("sends a strict content security policy", () => {
    const csp = /Content-Security-Policy "([^"]+)"/.exec(caddyfile)?.[1] ?? "";
    for (const d of ["default-src 'self'", "script-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "worker-src 'self'", "manifest-src 'self'"]) {
      expect(csp, d).toContain(d);
    }
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
  });
});
