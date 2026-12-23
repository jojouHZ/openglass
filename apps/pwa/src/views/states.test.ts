// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// R5.2 guards: a failed request must never look like an empty result, and a
// failed action must tell the user.

import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory } from "vue-router";
import { describe, expect, it, vi } from "vitest";

import { ApiRequestError, bindApiClient, type ApiClient } from "@openglass/core";

import { createAppRouter } from "../router";
import S6ContactSearch from "./S6ContactSearch.vue";

const stranger = { id: "u-n", displayName: "Nina", tag: "nina#1", avatarUrl: null, createdAt: "2026-01-01T00:00:00Z" };
const limited = () => new ApiRequestError(429, { code: "rate_limited", message: "slow down", details: { retryAfterS: 5 } });

function setup(over: { search?: () => Promise<unknown>; request?: () => Promise<unknown> }) {
  const api = {
    setAccessToken: vi.fn(),
    users: { search: vi.fn(over.search ?? (async () => ({ users: [] }))) },
    contacts: {
      list: vi.fn(async () => ({ contacts: [] })),
      listRequests: vi.fn(async () => ({ incoming: [], outgoing: [] })),
      request: vi.fn(over.request ?? (async () => ({ relationship: "request_sent" }))),
    },
  } as unknown as ApiClient;
  bindApiClient(api);
  setActivePinia(createPinia());
  return mount(S6ContactSearch, { global: { plugins: [createAppRouter(createMemoryHistory())] } });
}

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

describe("S6 contact search states", () => {
  it("shows 'no results' only when the search really found nobody", async () => {
    const w = setup({ search: async () => ({ users: [] }) });
    await settle(50);
    await w.find('[data-testid="contact-search-input"]').setValue("zzz");
    await settle();
    expect(w.find('[data-testid="empty"]').text()).toContain("no results");
  });

  // F-R5.4: a failed search (rate limit, network) is rendered as "no results".
  it.skip("a failed search is not shown as 'no results' (F-R5.4)", async () => {
    const w = setup({ search: async () => { throw limited(); } });
    await settle(50);
    await w.find('[data-testid="contact-search-input"]').setValue("nina");
    await settle();
    expect(w.find('[data-testid="empty"]').text()).not.toContain("no results");
  });

  // F-R5.5: a failed "add contact" is swallowed; the user sees nothing.
  it.skip("a failed contact request tells the user (F-R5.5)", async () => {
    const w = setup({
      search: async () => ({ users: [stranger] }),
      request: async () => { throw limited(); },
    });
    await settle(50);
    await w.find('[data-testid="contact-search-input"]').setValue("nina");
    await settle();
    await w.find('[data-testid="add-contact"]').trigger("click");
    await settle(50);
    expect(w.text().toLowerCase()).toMatch(/failed|try again|too many|slow|wait|could not/);
  });
});
