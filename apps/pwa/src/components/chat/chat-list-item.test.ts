// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// UX-2: the private-invite mask sits next to the unread counter on the right,
// slightly overlapping it, with the mask on top; the active-session chip also
// uses the mask (mask = verified private session).

import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { describe, expect, it } from "vitest";
import type { ChatSummary, User } from "@openglass/core";
import ChatListItem from "./ChatListItem.vue";

function chat(unread: number): ChatSummary {
  return {
    id: "c", type: "direct", title: null, memberCount: 2, pinned: false,
    lastActivityAt: new Date(0).toISOString(), unreadCount: unread,
    peer: { id: "p", displayName: "Bob", tag: "bob#1" } as User,
  } as ChatSummary;
}

describe("chat list private markers", () => {
  it("puts the invite mask beside the unread counter, overlapping it and on top", () => {
    const w = mount(ChatListItem, { props: { chat: chat(3), privateInvite: true }, global: { plugins: [createPinia()] } });
    const badge = w.get('[data-testid="private-invite-badge"]');
    const unread = w.get('[data-testid="unread"]');
    // same row, on the right: neither is inside the avatar block
    expect(badge.element.parentElement).toBe(unread.element.parentElement);
    expect(badge.classes()).toEqual(expect.arrayContaining(["z-10", "-mr-2"]));
    expect(unread.classes()).not.toContain("z-10");
    // the mask comes first so the counter tucks under it
    const kids = [...badge.element.parentElement!.children];
    expect(kids.indexOf(badge.element)).toBeLessThan(kids.indexOf(unread.element));
  });

  it("shows the mask alone when nothing is unread", () => {
    const w = mount(ChatListItem, { props: { chat: chat(0), privateInvite: true }, global: { plugins: [createPinia()] } });
    expect(w.find('[data-testid="private-invite-badge"]').exists()).toBe(true);
    expect(w.find('[data-testid="unread"]').exists()).toBe(false);
  });

  it("the active-session chip carries the mask, not a lock", () => {
    const w = mount(ChatListItem, { props: { chat: chat(0), privateActive: true }, global: { plugins: [createPinia()] } });
    const chip = w.get('[data-testid="private-chip"]');
    expect(chip.find(".lucide-venetian-mask").exists()).toBe(true);
    expect(chip.find(".lucide-lock").exists()).toBe(false);
  });
});
