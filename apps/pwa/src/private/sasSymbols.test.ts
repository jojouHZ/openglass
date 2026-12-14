// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";

import engine from "../../../../packages/core/src/private/engine.ts?raw";
import { SAS_OBJECTS } from "./sasSymbols";

// R3.2 guard: the symbol table is part of the verification contract. Index i
// must mean the same object on every client, every entry must be tellable
// apart by sight and by voice, and the table must match the core's alphabet.
describe("SAS symbol table", () => {
  it("has exactly the number of symbols the core engine draws from", () => {
    const count = Number(/SAS_SYMBOL_COUNT = (\d+)/.exec(engine)?.[1]);
    expect(count).toBe(128);
    expect(SAS_OBJECTS).toHaveLength(count);
  });

  it("has unique labels and unique icons, spoken as single plain words", () => {
    const labels = SAS_OBJECTS.map((s) => s.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(new Set(SAS_OBJECTS.map((s) => s.icon)).size).toBe(SAS_OBJECTS.length);
    for (const l of labels) expect(l).toMatch(/^[a-z]{2,12}$/);
  });
});
