// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// S9a group management — real HttpApiClient against the MSW node server.
// Fixture group: jojou=owner (all rights), anna=member+invite, dima=member.

import { mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bindApiClient,
  useChatsStore,
  useContactsStore,
  useSessionStore,
} from "@openglass/core";
import { createMockNodeApiClient } from "@openglass/core/api/mock/node";
import { groupChatId, groupPal } from "@openglass/core/api/mock/fixtures";

import { pinia } from "../pinia";
import { createAppRouter } from "../router";
import S9aGroupManage from "./S9aGroupManage.vue";

const ctx = createMockNodeApiClient({
  mode: "mock",
  baseUrl: "/api/v1",
  wsUrl: "/api/v1/ws",
});
bindApiClient(ctx.api);
const router = createAppRouter(createMemoryHistory());

const session = () => useSessionStore(pinia);
const chats = () => useChatsStore(pinia);

// fixed settle time, then wait for in-flight mocked requests to finish
async function flush(ms = 350) {
  await new Promise((r) => setTimeout(r, ms));
  await ctx.idle();
}

async function mountManage() {
  await router.push({ name: "s9a-group-manage", params: { chatId: groupChatId } });
  const w = mount(S9aGroupManage, { global: { plugins: [router, pinia] } });
  await flush();
  return w;
}

beforeAll(async () => {
  localStorage.clear();
  await session().requestOtp("jojou@openglass.demo");
  await session().verifyOtp("123456", "vitest");
});
afterAll(() => ctx.server.close());

describe("S9a group management", () => {
  it("shows a loading state while the group details are still on the way", async () => {
    const orig = ctx.api.chats.get;
    const pending: Array<() => void> = [];
    ctx.api.chats.get = (id) => new Promise((res) => { pending.push(() => res(orig(id))); });
    chats().$patch({ details: {} });
    try {
      await router.push({ name: "s9a-group-manage", params: { chatId: groupChatId } });
      const w = mount(S9aGroupManage, { global: { plugins: [router, pinia] } });
      await vi.waitFor(() => expect(w.find('[data-testid="loading"]').exists()).toBe(true));
      ctx.api.chats.get = orig;
      pending.forEach((release) => release());
      await vi.waitFor(() => expect(w.find('[data-testid="loading"]').exists()).toBe(false));
      expect(w.findAll('[data-testid="member-row"]').length).toBeGreaterThan(0);
      w.unmount();
    } finally {
      ctx.api.chats.get = orig;
    }
  });

  it("lists members with role and rights labels", async () => {
    const w = await mountManage();
    const rows = w.findAll('[data-testid="member-row"]');
    expect(rows).toHaveLength(3);
    expect(w.text()).toContain("3 members");
    // owner row labeled, anna shows her invite chip, dima shows tag
    expect(w.findAll('[data-testid="user-tag"]').map((t) => t.text())).toEqual(
      expect.arrayContaining(["you", "invite members", "dima#5150"]),
    );
  });

  // tap a member row until the app has navigated: a tap that lands before the
  // member list is rendered, or while a previous navigation settles, is lost
  async function tapUntil(w: Awaited<ReturnType<typeof mountManage>>, who: string, route: string) {
    await vi.waitFor(async () => {
      if (router.currentRoute.value.name !== route) {
        await w
          .findAll('[data-testid="member-row"]')
          .find((r) => r.text().includes(who))
          ?.trigger("click");
      }
      expect(router.currentRoute.value.name).toBe(route);
    });
  }

  it("tapping a member: a contact opens the chat, anyone else (and you) the profile; actions are a separate button", async () => {
    const w = await mountManage();
    await tapUntil(w, "dima", "s5-chat-view");
    expect(w.find('[data-testid="member-sheet"]').exists()).toBe(false); // no sheet on a plain tap
    w.unmount();

    // not a contact (any more) -> profile
    const contacts = useContactsStore(pinia);
    const saved = contacts.list;
    contacts.list = contacts.list.filter((c) => c.user.id !== groupPal.id);
    await router.push({ name: "s9a-group-manage", params: { chatId: groupChatId } });
    const w0 = await mountManage();
    await tapUntil(w0, "dima", "s7-contact-profile");
    expect(router.currentRoute.value.params.userId).toBe(groupPal.id);
    contacts.list = saved;
    w0.unmount();

    await router.push({ name: "s9a-group-manage", params: { chatId: groupChatId } });
    const w2 = await mountManage();
    const me = w2.findAll('[data-testid="member-row"]').find((r) => r.text().includes("you"))!;
    expect(me.find('[data-testid="member-manage"]').exists()).toBe(false); // nothing to manage on yourself
    await tapUntil(w2, "you", "s7-contact-profile");
    w2.unmount();
    await router.push({ name: "s9a-group-manage", params: { chatId: groupChatId } });
  });

  it("owner opens member sheet; rights toggle patches the member", async () => {
    const w = await mountManage();
    const dimaRow = w.findAll('[data-testid="member-row"]').find((r) => r.text().includes("dima"));
    await dimaRow!.find('[data-testid="member-manage"]').trigger("click");
    // the sheet mounts through a portal/presence layer — wait for it
    await vi.waitFor(() => expect(w.find('[data-testid="member-sheet"]').exists()).toBe(true));
    const sheet = w.find('[data-testid="member-sheet"]');
    // touch floor (class contract — E2E measures real boxes elsewhere)
    expect(sheet.find('[data-testid="right-pinMessages"]').classes()).toContain("min-h-11");
    expect(sheet.find('[data-testid="remove-member"]').classes()).toContain("min-h-11");
    // grant pinMessages — label moves from tag to a chip list
    await sheet.find('[data-testid="right-pinMessages"]').trigger("click");
    await vi.waitFor(() => {
      const dima = chats().details[groupChatId]?.members?.find((m) => m.user.id === groupPal.id);
      expect(dima?.rights?.pinMessages).toBe(true);
    });
  });

  it("add member picker excludes existing members", async () => {
    const w = await mountManage();
    await w.find('[data-testid="add-member"]').trigger("click");
    const pickerNames = () =>
      w.findAll('[data-testid="add-row"] [data-testid="user-name"]').map((n) => n.text());
    await vi.waitFor(() => expect(pickerNames()).toContain("kostya"));
    const names = pickerNames();
    expect(names).not.toContain("anna");
    expect(names).not.toContain("dima");
    // pick kostya specifically, then wait for the confirm button to enable
    await w
      .findAll('[data-testid="add-row"]')
      .find((r) => r.text().includes("kostya"))!
      .trigger("click");
    await vi.waitFor(() =>
      expect(w.find('[data-testid="add-confirm"]').attributes("disabled")).toBeUndefined(),
    );
    await w.find('[data-testid="add-confirm"]').trigger("click");
    // an added contact is invited, not joined
    await vi.waitFor(() => {
      expect(chats().details[groupChatId]?.invited?.map((u) => u.displayName)).toContain("kostya");
    });
    expect(chats().details[groupChatId]?.members).toHaveLength(3);
    // the invited user shows in their own section and is not offered again
    expect(w.find('[data-testid="invited-header"]').exists()).toBe(true);
    expect(w.findAll('[data-testid="invited-row"]')).toHaveLength(1);
  });

  it("leave group removes the chat locally and returns to S4", async () => {
    const w = await mountManage();
    await w.find('[data-testid="leave-group"]').trigger("click");
    await w.find('[data-testid="confirm-action"]').trigger("click");
    await vi.waitFor(() => {
      expect(router.currentRoute.value.name).toBe("s4-chat-list");
    });
    expect(chats().details[groupChatId]).toBeUndefined();
    await vi.waitFor(() => {
      expect(chats().chats.find((c) => c.id === groupChatId)).toBeUndefined();
    });
  });
});
