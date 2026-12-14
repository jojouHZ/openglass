// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";

// R3.5 guard: who may import what around the private layer. The core's
// private modules stay self-contained, the public core never pulls them in
// (except the erased type exports), and the PWA reaches the private core only
// through erased types plus the one dynamic boot import.
const core = import.meta.glob(
  ["../../../../packages/core/src/**/*.ts", "!../../../../packages/core/src/**/*.test.ts"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;
const pwa = import.meta.glob(
  ["../**/*.ts", "../**/*.vue", "!../**/*.test.ts"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

const specs = (src: string): { spec: string; line: string }[] =>
  [...src.matchAll(/^(?:import|export)\b[^;]*?from\s+["']([^"']+)["']|^\s*import\(["']([^"']+)["']\)/gm)].map(
    (m) => ({ spec: m[1] ?? m[2], line: m[0] }),
  );

describe("private layer import boundary", () => {
  const privateFiles = Object.entries(core).filter(([p]) => p.includes("/src/private/"));
  const publicFiles = Object.entries(core).filter(([p]) => !p.includes("/src/private/"));

  it("sees the files it is meant to guard", () => {
    expect(privateFiles.length).toBeGreaterThanOrEqual(8);
    expect(publicFiles.length).toBeGreaterThan(5);
  });

  it("core private modules import only siblings, pinia and the API transport/types", () => {
    const allowed = [/^\.\/[a-z]+$/, /^pinia$/, /^vue$/, /^\.\.\/api\/schema\.gen$/, /^\.\.\/api\/http\/transport$/];
    for (const [path, src] of privateFiles) {
      for (const { spec } of specs(src)) {
        expect(allowed.some((re) => re.test(spec)), `${path} imports ${spec}`).toBe(true);
      }
    }
  });

  it("the public core pulls private code only through erased type exports in index.ts", () => {
    for (const [path, src] of publicFiles) {
      for (const { spec, line } of specs(src)) {
        if (!/(^|\/)private\//.test(spec)) continue;
        expect(path.endsWith("/src/index.ts") && /^export type\b/.test(line), `${path} imports ${spec}`).toBe(true);
      }
    }
  });

  it("the PWA imports private core modules as types only, except the dynamic boot", () => {
    for (const [path, src] of Object.entries(pwa)) {
      for (const { spec, line } of specs(src)) {
        if (!spec.startsWith("@openglass/core/private")) continue;
        const ok = /^import type\b/.test(line) || (path.endsWith("/privateBoot.ts") && /^\s*import\(/.test(line));
        expect(ok, `${path}: ${line.trim()}`).toBe(true);
        expect(spec, path).toBe("@openglass/core/private/remote");
      }
    }
  });
});
