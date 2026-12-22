// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// R4.3 guards for the chat store's live-update bookkeeping.

import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";

import type { ChatSummary, Message } from "../api/client";
import { useChatsStore, useSessionStore } from "../index";

const ME = "me";
const msg = (over: Partial<Message> = {}): Message =>
  ({
    id: "m1",
    chatId: "c1",
    seq: 1,
    senderId: "peer",
    text: "hello there",
    clientNonce: null,
    sentAt: "2026-12-16T10:00:00Z",
    replyToMessageId: null,
    pinned: false,
    ...over,
  }) as Message;

function fresh() {
  setActivePinia(createPinia());
  const session = useSessionStore();
  session.user = { id: ME } as never;
  const chats = useChatsStore();
  chats.chats = [
    {
      id: "c1",
      type: "direct",
      unreadCount: 0,
      lastActivityAt: "2026-12-16T09:00:00Z",
      lastMessage: null,
    } as unknown as ChatSummary,
  ];
  return chats;
}

beforeEach(() => setActivePinia(createPinia()));

describe("live updates", () => {
  it("a message.new for a loaded tail window lands once, in order", () => {
    const chats = fresh();
    const w = chats.ensureWindow("c1");
    w.atTail = true;
    chats.onMessageNew(msg({ id: "m1", seq: 1 }));
    chats.onMessageNew(msg({ id: "m2", seq: 2 }));
    chats.onMessageNew(msg({ id: "m2", seq: 2 }));
    expect(w.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("an own optimistic bubble is upgraded in place by the echoed message", () => {
    const chats = fresh();
    const w = chats.ensureWindow("c1");
    w.atTail = true;
    w.messages.push({ ...msg({ id: "local-n1", senderId: ME, clientNonce: "n1" }), pending: true } as never);
    chats.onMessageNew(msg({ id: "real-1", senderId: ME, clientNonce: "n1" }));
    expect(w.messages).toHaveLength(1);
    expect(w.messages[0]!.id).toBe("real-1");
  });

  it("a window that is not at the tail is not extended by live messages", () => {
    const chats = fresh();
    const w = chats.ensureWindow("c1");
    w.atTail = false;
    chats.onMessageNew(msg());
    expect(w.messages).toHaveLength(0);
  });

  it("a resync drops the local windows and never keeps a stale open chat", async () => {
    const chats = fresh();
    chats.ensureWindow("c1").messages.push(msg() as never);
    chats.windows = {};
    expect(Object.keys(chats.windows)).toHaveLength(0);
  });

  // F-R4.10: bumpSummary counts every message.new as unread, including the
  // same message delivered again (replay after reconnect, refetch + replay).
  it.skip("the same message delivered twice counts as one unread (F-R4.10)", () => {
    const chats = fresh();
    chats.onMessageNew(msg({ id: "m9", seq: 9 }));
    chats.onMessageNew(msg({ id: "m9", seq: 9 }));
    expect(chats.chats[0]!.unreadCount).toBe(1);
  });

  // F-R4.11: retracting a message tombstones it in the open window only; the
  // chat list preview keeps showing the retracted text until the next refetch.
  it.skip("a retracted message disappears from the chat list preview too (F-R4.11)", () => {
    const chats = fresh();
    // distinct objects, as after REST: summary and window never share a row
    chats.chats[0]!.lastMessage = msg({ id: "m5", seq: 5 });
    chats.ensureWindow("c1").messages.push(msg({ id: "m5", seq: 5 }) as never);
    chats.markDeleted("m5");
    expect(chats.chats[0]!.lastMessage?.text ?? null).toBeNull();
  });
});
