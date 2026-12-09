// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// S6 contacts/search + S7 profile — consent model, real HttpApiClient
// against the MSW node server. Fixture roster: anna/dima/kostya are contacts,
// lena has a pending request FROM me, mira and oleg have pending
// requests TO me, nina is a stranger. Test order matters — the shared
// store reflects mutations across cases (same as a live session).

import { mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ApiRequestError,
  bindApiClient,
  useContactsStore,
  useSessionStore,
} from "@openglass/core";
import { createMockNodeApiClient } from "@openglass/core/api/mock/node";
import { incomingOnly, lena, stranger, suitor } from "@openglass/core/api/mock/fixtures";

import { pinia } from "../pinia";
import { createAppRouter } from "../router";
import S6ContactSearch from "./S6ContactSearch.vue";
import S7ContactProfile from "./S7ContactProfile.vue";

const ctx = createMockNodeApiClient({
  mode: "mock",
  baseUrl: "/api/v1",
  wsUrl: "/api/v1/ws",
});
bindApiClient(ctx.api);
const router = createAppRouter(createMemoryHistory());

const session = () => useSessionStore(pinia);
const contacts = () => useContactsStore(pinia);

// fixed settle time, then wait for in-flight mocked requests to finish
async function flush(ms = 350) {
  await new Promise((r) => setTimeout(r, ms));
  await ctx.idle();
}

beforeAll(async () => {
  localStorage.clear();
  await session().requestOtp("jojou@openglass.demo");
  await session().verifyOtp("123456", "vitest");
});
afterAll(() => ctx.server.close());

describe("S6 contacts and requests", () => {
  it("separates contacts, incoming requests and sent requests", async () => {
    const w = mount(S6ContactSearch, { global: { plugins: [router, pinia] } });
    await flush();
    const text = (sel: string) => w.findAll(sel).map((n) => n.text());
    // accepted contacts only
    const contactNames = w
      .findAll('[data-testid="user-row"] [data-testid="user-name"]')
      .map((n) => n.text());
    expect(contactNames).toEqual(expect.arrayContaining(["anna", "dima", "kostya"]));
    expect(contactNames).not.toContain("lena");
    expect(contactNames).not.toContain("mira");
    // incoming requests offer accept / decline
    expect(w.find('[data-testid="requests-header"]').text()).toContain("2");
    expect(text('[data-testid="incoming-request"] [data-testid="user-name"]')).toEqual(
      expect.arrayContaining(["mira", "oleg"]),
    );
    expect(w.findAll('[data-testid="req-accept"]')).toHaveLength(2);
    // a sent request is pending + cancelable, never a contact
    expect(text('[data-testid="outgoing-request"] [data-testid="user-name"]')).toEqual(["lena"]);
    expect(w.find('[data-testid="req-cancel"]').exists()).toBe(true);
    expect(contacts().isContact(lena.id)).toBe(false);
  });

  it("is a root screen: titled, no back button, sections labelled, search not stealing focus", async () => {
    const w = mount(S6ContactSearch, { global: { plugins: [router, pinia] }, attachTo: document.body });
    await vi.waitFor(() => {
      expect(w.find('[data-testid="contacts-header"]').exists()).toBe(true);
    });
    expect(w.find("h1").text()).toBe("Contacts");
    expect(w.find('[aria-label="back"]').exists()).toBe(false);
    expect(w.find('[data-testid="contacts-header"]').text()).toMatch(/all contacts · \d+/);
    expect(w.find('[data-testid="requests-header"]').text()).toMatch(/^requests\s*2/i);
    expect(w.find('[data-testid="req-accept"]').text()).toBe("Accept");
    expect(document.activeElement).not.toBe(w.find('[data-testid="contact-search-input"]').element);
    w.unmount();
  });

  it("queries filter the local roster without duplicating global hits", async () => {
    const w = mount(S6ContactSearch, { global: { plugins: [router, pinia] } });
    await flush();
    await w.find('[data-testid="contact-search-input"]').setValue("an");
    await flush(400);
    const names = w.findAll('[data-testid="user-name"]').map((n) => n.text());
    expect(names).toContain("anna");
    expect(names.filter((n) => n === "anna")).toHaveLength(1);
  });

  it("global result sends a request — it becomes 'requested', never a contact", async () => {
    const w = mount(S6ContactSearch, { global: { plugins: [router, pinia] } });
    await flush();
    await w.find('[data-testid="contact-search-input"]').setValue("nina");
    await flush(400); // debounce 300 + latency
    const addBtn = w.find('[data-testid="add-contact"]');
    expect(addBtn.exists()).toBe(true);
    await addBtn.trigger("click");
    await flush();
    expect(contacts().hasOutgoing(stranger.id)).toBe(true);
    expect(contacts().isContact(stranger.id)).toBe(false);
    expect(w.find('[data-testid="add-contact"]').exists()).toBe(false);
    expect(w.find('[data-testid="request-sent"]').text()).toContain("requested");
  });

  it("accepting an incoming request creates the contact", async () => {
    const w = mount(S6ContactSearch, { global: { plugins: [router, pinia] } });
    await flush();
    const row = w
      .findAll('[data-testid="incoming-request"]')
      .find((r) => r.text().includes("mira"))!;
    await row.find('[data-testid="req-accept"]').trigger("click");
    await flush();
    expect(contacts().isContact(incomingOnly.id)).toBe(true);
    expect(contacts().hasIncoming(incomingOnly.id)).toBe(false);
  });

  it("cancel withdraws a sent request", async () => {
    const w = mount(S6ContactSearch, { global: { plugins: [router, pinia] } });
    await flush();
    const row = w
      .findAll('[data-testid="outgoing-request"]')
      .find((r) => r.text().includes("lena"))!;
    await row.find('[data-testid="req-cancel"]').trigger("click");
    await flush();
    expect(contacts().hasOutgoing(lena.id)).toBe(false);
  });

  it("tapping a contact opens the chat with them; anyone else opens the profile", async () => {
    await router.push({ name: "s6-contact-search" });
    const w = mount(S6ContactSearch, { global: { plugins: [router, pinia] } });
    await vi.waitFor(() => expect(w.find('[data-testid="contacts-header"]').exists()).toBe(true));
    // a request row is not a contact: no chat possible yet -> profile
    await w.find('[data-testid="outgoing-request"], [data-testid="incoming-request"]').trigger("click");
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe("s7-contact-profile"));
    await router.push({ name: "s6-contact-search" });

    // a mutual contact -> straight into the conversation
    const contactRow = w
      .findAll('[data-testid="user-row"]')
      .find((r) => !r.attributes("data-testid")?.includes("request") && r.find('[data-testid="user-tag"]').exists() && contacts().isContact(contacts().list[0]!.user.id) && r.text().includes(contacts().list[0]!.user.displayName))!;
    await contactRow.trigger("click");
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe("s5-chat-view"));
    w.unmount();
  });
});

describe("S7 contact profile", () => {
  it("mutual contact shows message + remove; message opens the direct chat", async () => {
    await router.push({ name: "s7-contact-profile", params: { userId: incomingOnly.id } });
    const w = mount(S7ContactProfile, { global: { plugins: [router, pinia] } });
    await flush();
    // mira was accepted in the S6 test above — now mutual
    expect(w.find('[data-testid="badge"]').text()).toContain("mutual");
    await w.find('[data-testid="action-message"]').trigger("click");
    await vi.waitFor(() => {
      expect(router.currentRoute.value.name).toBe("s5-chat-view");
    });
    expect(w.find('[data-testid="action-remove"]').exists()).toBe(true);
  });

  it("incoming request offers accept / decline; decline is final for the target", async () => {
    await router.push({ name: "s7-contact-profile", params: { userId: suitor.id } });
    const w = mount(S7ContactProfile, { global: { plugins: [router, pinia] } });
    await flush();
    expect(w.find('[data-testid="badge"]').text()).toContain("wants to connect");
    expect(w.find('[data-testid="action-accept"]').exists()).toBe(true);
    expect(w.find('[data-testid="action-message"]').exists()).toBe(false);
    await w.find('[data-testid="action-decline"]').trigger("click");
    await flush();
    expect(contacts().hasIncoming(suitor.id)).toBe(false);
    expect(contacts().isContact(suitor.id)).toBe(false);
    // back to a stranger: the target can send their own request later
    expect(w.find('[data-testid="action-add"]').exists()).toBe(true);
  });

  // BUG-1: a pending request cannot be re-sent (the server keeps one request
  // per pair), so "send again" was a button that did nothing — it is gone
  it("outgoing request shows the pending state and cancel, no dead resend button", async () => {
    await router.push({ name: "s7-contact-profile", params: { userId: stranger.id } });
    const w = mount(S7ContactProfile, { global: { plugins: [router, pinia] } });
    await vi.waitFor(() => {
      expect(w.find('[data-testid="request-pending"]').exists()).toBe(true);
    });
    // nina was requested in the S6 test
    expect(w.find('[data-testid="badge"]').text()).toContain("request sent");
    expect(w.find('[data-testid="action-remove"]').exists()).toBe(false);
    expect(w.find('[data-testid="action-resend"]').exists()).toBe(false);
    expect(contacts().outgoing.filter((r) => r.user.id === stranger.id)).toHaveLength(1);
    await w.find('[data-testid="action-cancel"]').trigger("click");
    await vi.waitFor(() => {
      expect(contacts().hasOutgoing(stranger.id)).toBe(false);
      expect(w.find('[data-testid="action-add"]').exists()).toBe(true);
    });
  });

  it("removing a mutual contact needs confirmation and drops both sides", async () => {
    await router.push({ name: "s7-contact-profile", params: { userId: incomingOnly.id } });
    const w = mount(S7ContactProfile, { global: { plugins: [router, pinia] } });
    await flush();
    await w.find('[data-testid="action-remove"]').trigger("click");
    expect(w.find('[data-testid="confirm-dialog"]').exists()).toBe(true);
    await w.find('[data-testid="confirm-action"]').trigger("click");
    await flush();
    expect(contacts().isContact(incomingOnly.id)).toBe(false);
    expect(w.find('[data-testid="action-add"]').exists()).toBe(true);
  });

  it("a failed profile load shows an error with a retry, never a blank screen", async () => {
    const orig = ctx.api.users.get;
    ctx.api.users.get = () => Promise.reject(new ApiRequestError(500, { code: "internal", message: "boom" }));
    try {
      await router.push({ name: "s7-contact-profile", params: { userId: stranger.id } });
      const w = mount(S7ContactProfile, { global: { plugins: [router, pinia] } });
      await vi.waitFor(() => expect(w.find('[data-testid="load-error"]').exists()).toBe(true));
      expect(w.find('[data-testid="load-error"]').attributes("role")).toBe("alert");
      expect(w.find('[data-testid="not-found"]').exists()).toBe(false);
      ctx.api.users.get = orig;
      await w.find('[data-testid="load-retry"]').trigger("click");
      await vi.waitFor(() => expect(w.find('[data-testid="display-name"]').exists()).toBe(true));
      expect(w.find('[data-testid="load-error"]').exists()).toBe(false);
      w.unmount();
    } finally {
      ctx.api.users.get = orig;
    }
  });

  it("unknown user renders the not-found state", async () => {
    await router.push({
      name: "s7-contact-profile",
      params: { userId: "00000000-0000-4000-8000-0000000000ff" },
    });
    const w = mount(S7ContactProfile, { global: { plugins: [router, pinia] } });
    await flush();
    expect(w.find('[data-testid="not-found"]').exists()).toBe(true);
  });
});

describe("S7 report (F4)", () => {
  async function openProfile() {
    await router.push({ name: "s7-contact-profile", params: { userId: stranger.id } });
    const w = mount(S7ContactProfile, { global: { plugins: [router, pinia] } });
    await vi.waitFor(() => {
      expect(w.find('[data-testid="action-report"]').exists()).toBe(true);
    });
    return w;
  }
  // the dialog mounts a tick after the click — wait for it before typing
  async function openReportDialog(w: ReturnType<typeof mount>) {
    // a click before the profile is interactive is lost, so click until it opens
    await vi.waitFor(async () => {
      if (!w.find('[data-testid="report-dialog"]').exists()) {
        await w.find('[data-testid="action-report"]').trigger("click");
      }
      expect(w.find('[data-testid="report-dialog"]').exists()).toBe(true);
    });
  }
  const submit = (w: ReturnType<typeof mount>) =>
    w.find('[data-testid="report-submit"]').element as HTMLButtonElement;

  it("offers a report action; empty or whitespace-only reasons cannot be sent", async () => {
    const w = await openProfile();
    expect(w.find('[data-testid="report-dialog"]').exists()).toBe(false);
    await openReportDialog(w);
    expect(w.find('[data-testid="report-dialog"]').text()).toContain("not told");
    expect(submit(w).disabled).toBe(true);
    await w.find('[data-testid="report-reason"]').setValue("   \n ");
    expect(submit(w).disabled).toBe(true);
    await w.find('[data-testid="report-reason"]').setValue("spam");
    expect(submit(w).disabled).toBe(false);
    expect(w.find('[data-testid="report-counter"]').text()).toBe("4 / 1024");
    w.unmount();
  });

  it("more than 1024 characters disables sending and flags the counter", async () => {
    const w = await openProfile();
    await openReportDialog(w);
    await w.find('[data-testid="report-reason"]').setValue("x".repeat(1025));
    expect(submit(w).disabled).toBe(true);
    expect(w.find('[data-testid="report-counter"]').classes()).toContain("text-danger");
    await w.find('[data-testid="report-reason"]').setValue("é".repeat(1024));
    expect(submit(w).disabled).toBe(false);
    w.unmount();
  });

  it("sends the trimmed reason, then confirms receipt without promising an outcome", async () => {
    const orig = ctx.api.reports.report;
    const calls: Array<{ userId: string; reason: string }> = [];
    ctx.api.reports.report = (body) => {
      calls.push(body);
      return orig(body);
    };
    try {
      const w = await openProfile();
      await openReportDialog(w);
      await w.find('[data-testid="report-reason"]').setValue("  rude in group  ");
      await w.find('[data-testid="report-submit"]').trigger("click");
      await vi.waitFor(() => {
        expect(w.find('[data-testid="report-done"]').exists()).toBe(true);
      });
      expect(calls).toEqual([{ userId: stranger.id, reason: "rude in group" }]);
      expect(w.find('[data-testid="report-done"]').text()).toContain("will not be told");
      await w.find('[data-testid="report-close"]').trigger("click");
      expect(w.find('[data-testid="report-dialog"]').exists()).toBe(false);
      w.unmount();
    } finally {
      ctx.api.reports.report = orig;
    }
  });

  it("a rate-limit answer keeps the text and says to try later", async () => {
    const orig = ctx.api.reports.report;
    ctx.api.reports.report = () =>
      Promise.reject(new ApiRequestError(429, { code: "rate_limited", message: "slow down" }));
    try {
      const w = await openProfile();
      await openReportDialog(w);
      await w.find('[data-testid="report-reason"]').setValue("again");
      await w.find('[data-testid="report-submit"]').trigger("click");
      await vi.waitFor(() => {
        expect(w.find('[data-testid="report-error"]').text()).toContain("too many reports");
      });
      expect((w.find('[data-testid="report-reason"]').element as HTMLTextAreaElement).value).toBe("again");
      expect(submit(w).disabled).toBe(false); // retry is possible
      w.unmount();
    } finally {
      ctx.api.reports.report = orig;
    }
  });

  it("the open-reports cap (409) explains itself and keeps the text", async () => {
    const orig = ctx.api.reports.report;
    ctx.api.reports.report = () =>
      Promise.reject(
        new ApiRequestError(409, {
          code: "conflict",
          message: "max",
          details: { reason: "open_reports_limit", limit: 50 },
        }),
      );
    try {
      const w = await openProfile();
      await openReportDialog(w);
      await w.find('[data-testid="report-reason"]').setValue("one more");
      await w.find('[data-testid="report-submit"]').trigger("click");
      await vi.waitFor(() => {
        expect(w.find('[data-testid="report-error"]').text()).toContain("maximum number of open reports");
      });
      expect((w.find('[data-testid="report-reason"]').element as HTMLTextAreaElement).value).toBe("one more");
      w.unmount();
    } finally {
      ctx.api.reports.report = orig;
    }
  });

  it("cancel closes the dialog without sending anything", async () => {
    const orig = ctx.api.reports.report;
    let called = 0;
    ctx.api.reports.report = (b) => {
      called++;
      return orig(b);
    };
    try {
      const w = await openProfile();
      await openReportDialog(w);
      await w.find('[data-testid="report-reason"]').setValue("never mind");
      await w.find('[data-testid="report-cancel"]').trigger("click");
      expect(w.find('[data-testid="report-dialog"]').exists()).toBe(false);
      expect(called).toBe(0);
      w.unmount();
    } finally {
      ctx.api.reports.report = orig;
    }
  });
});
