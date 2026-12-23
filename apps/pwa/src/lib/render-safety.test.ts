// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";

// R4.6 guard: user-controlled text (messages, names, tags, file names) is only
// ever rendered through Vue's escaping interpolation. No raw-HTML sink and no
// script-capable construct may enter the client sources, and the only dynamic
// resource attributes are the two audited ones.
const pwa = import.meta.glob(["../**/*.vue", "../**/*.ts", "!../**/*.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const core = import.meta.glob(
  [
    "../../../../packages/core/src/**/*.ts",
    "!../../../../packages/core/src/**/*.test.ts",
    "!../../../../packages/core/src/api/schema.gen.ts",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;
const all = { ...pwa, ...core };

const SINKS: [string, RegExp][] = [
  ["v-html", /\bv-html\b/],
  ["innerHTML", /\binnerHTML\b/],
  ["outerHTML", /\bouterHTML\b/],
  ["insertAdjacentHTML", /insertAdjacentHTML/],
  ["document.write", /document\.write/],
  ["eval", /\beval\s*\(/],
  ["new Function", /new Function\s*\(/],
  ["srcdoc", /\bsrcdoc\b/],
  ["javascript: URL", /javascript:/i],
  ["window.open", /window\.open\s*\(/],
];

describe("client render safety", () => {
  it("scans the sources it is meant to guard", () => {
    expect(Object.keys(pwa).length).toBeGreaterThan(40);
    expect(Object.keys(core).length).toBeGreaterThan(20);
  });

  it("contains no raw-HTML or script-capable construct", () => {
    for (const [path, src] of Object.entries(all)) {
      for (const [name, re] of SINKS) {
        expect(re.test(src), `${path} uses ${name}`).toBe(false);
      }
    }
  });

  it("binds a dynamic src or href only in the two audited components", () => {
    const hits = Object.entries(pwa)
      .filter(([, src]) => /(?::|v-bind:)(?:src|href|srcset|action|formaction)\s*=/.test(src))
      .map(([p]) => p.split("/").pop())
      .sort();
    expect(hits).toEqual(["Avatar.vue", "AttachmentView.vue"].sort());
  });
});
