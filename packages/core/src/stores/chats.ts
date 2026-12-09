// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Chats store — chat list, per-chat message windows, realtime wiring.
// REST for state, WS for deltas (contract: send = REST+clientNonce,
// delivery = WS message.new). No outbox — failed sends are surfaced
// on the bubble, not queued.

import { defineStore } from "pinia";

import { ApiRequestError, type ApiClient } from "../api/client";
import type { Chat, ChatSummary, GroupInvite, GroupMember, MemberRights, Message, User } from "../api/client";
import type { Unsubscribe } from "../api/client";
import { useContactsStore } from "./contacts";
import { api, useSessionStore } from "./session";

export interface LocalMessage extends Message {
  /** client-only: optimistic send in flight / failed */
  pending?: boolean;
  failed?: boolean;
}

interface ChatWindow {
  messages: LocalMessage[]; // ascending seq
  nextCursor: string | null; // older page
  newerCursor: string | null; // newer page (after an `around` jump)
  loading: boolean;
  /** last page fetch failed — which direction to retry (manual retry row) */
  loadError: "tail" | "older" | "newer" | null;
  /** true once the newest tail is loaded (steady state) */
  atTail: boolean;
}

const emptyWindow = (): ChatWindow => ({
  messages: [],
  nextCursor: null,
  newerCursor: null,
  loading: false,
  loadError: null,
  atTail: false,
});

/** How long after sending an author may still edit a message (server-enforced). */
export const EDIT_WINDOW_MS = 15 * 60_000;

/** UI gate for the "edit" action — the server answers 403 `edit_window_closed`. */
export function canEdit(m: Message, myId: string | undefined, now = Date.now()): boolean {
  return (
    !!myId &&
    m.senderId === myId &&
    m.kind !== "system" &&
    !m.deletedAt &&
    now - new Date(m.sentAt).getTime() < EDIT_WINDOW_MS
  );
}

/**
 * The sentence for a system line, rendered for the viewer: the actor reads
 * "you", the other party reads the actor's name.
 */
export function systemText(m: Message, myId: string | undefined, peerName: string): string {
  if (m.systemEvent?.type === "contact_removed") {
    return m.systemEvent.actorId === myId
      ? `You removed ${peerName} from contacts — new messages are turned off. This chat stays as an archive.`
      : `${peerName} removed you from contacts — new messages are turned off. This chat stays as an archive.`;
  }
  return "";
}

/** Consecutive messages by one sender within this gap share a series. */
export const SERIES_GAP_MS = 5 * 60_000;

export const useChatsStore = defineStore("chats", {
  state: () => ({
    chats: [] as ChatSummary[],
    /** bumped when a pin may have changed — the pinned bar reloads on it */
    pinRevision: 0,
    /** pending group invitations addressed to me (not memberships) */
    invites: [] as GroupInvite[],
    invitesLoaded: false,
    /** full Chat objects (members for groups) — fetched on open */
    details: {} as Record<string, Chat>,
    windows: {} as Record<string, ChatWindow>,
    /** chatId → userIds typing right now */
    typing: {} as Record<string, Record<string, string>>,
    online: {} as Record<string, boolean>,
    /** chatId → peer's read cursor (✓✓ boundary on own messages) */
    peerReadSeq: {} as Record<string, number>,
    connState: "offline" as "connecting" | "online" | "offline",
    wsConnected: false,
    unsubs: [] as Unsubscribe[],
    reconnectTimer: null as ReturnType<typeof setTimeout> | null,
    reconnectAttempt: 0,
    /** Chat the user is looking at — suppresses its unread bumps. */
    activeChatId: null as string | null,
    /** last refreshChats failed — S4 shows a manual retry, never a false empty */
    chatsLoadError: false,
  }),

  getters: {
    window:
      (s) =>
      (chatId: string): ChatWindow =>
        s.windows[chatId] ?? emptyWindow(),
    typingIn: (s) => (chatId: string) => {
      const t = s.typing[chatId];
      if (!t) return null;
      const now = Date.now();
      return Object.keys(t).find((u) => new Date(t[u]!).getTime() > now) ?? null;
    },
    isOnline: (s) => (userId?: string) => !!userId && !!s.online[userId],
    /** unread messages across all chats — the Chats tab badge */
    totalUnread: (s) => s.chats.reduce((n, c) => n + (c.unreadCount ?? 0), 0),
  },

  actions: {
    isSaved(c: ChatSummary): boolean {
      const s = useSessionStore();
      return c.type === "direct" && c.peer?.id === s.user?.id;
    },

    /**
     * 401 = expired access token: rotate the pair and retry once.
     * Refresh rejection means the session is dead — teardown + logout.
     */
    async withAuthRetry<T>(fn: () => Promise<T>): Promise<T> {
      try {
        return await fn();
      } catch (e) {
        if (!(e instanceof ApiRequestError) || e.status !== 401) throw e;
      }
      const session = useSessionStore();
      try {
        await session.refreshTokens();
      } catch (e) {
        if (e instanceof ApiRequestError && e.status === 401) {
          await this.handleSessionRevoked();
        }
        throw e;
      }
      return fn();
    },

    /**
     * Failures surface on chatsLoadError instead of throwing — callers
     * (WS handlers, mount hooks) fire-and-forget this, and a silent
     * failure must never render as a false "no chats" empty state.
     */
    async refreshChats() {
      try {
        const { chats } = await this.withAuthRetry(() => api().chats.list());
        this.chats = sortChats(chats);
        this.chatsLoadError = false;
      } catch {
        this.chatsLoadError = true;
      }
    },

    /** S8 — contacts-only group create; lands in local state at once. */
    async createGroup(title: string, memberIds: string[]): Promise<Chat> {
      const { chat } = await api().groups.create({ title, memberIds });
      this.details[chat.id] = chat;
      void this.refreshChats();
      return chat;
    },

    async refreshInvites() {
      try {
        const { invites } = await api().groups.listInvites();
        this.invites = invites;
        this.invitesLoaded = true;
      } catch {
        /* the strip simply stays as it was */
      }
    },

    /** ws: invited to a group — listed once; the group itself stays invisible. */
    onGroupInvite(invite: GroupInvite) {
      if (!this.invites.some((i) => i.chatId === invite.chatId)) this.invites.unshift(invite);
    },

    /** ws: answered on another of my devices. */
    onGroupInviteResolved(chatId: string) {
      this.invites = this.invites.filter((i) => i.chatId !== chatId);
    },

    /** Accept → the group appears in the chat list. */
    async acceptInvite(chatId: string): Promise<Chat> {
      const { chat } = await api().groups.acceptInvite(chatId);
      this.details[chat.id] = chat;
      this.invites = this.invites.filter((i) => i.chatId !== chatId);
      void this.refreshChats();
      return chat;
    },

    async declineInvite(chatId: string) {
      await api().groups.declineInvite(chatId);
      this.invites = this.invites.filter((i) => i.chatId !== chatId);
    },

    /** Current user's GroupMember row in a group (rights/role source). */
    myMember(chatId: string): GroupMember | undefined {
      const s = useSessionStore();
      return this.details[chatId]?.members?.find((m) => m.user.id === s.user?.id);
    },

    /** Refetch the detail after a 204 group mutation; chat.updated may also merge it. */
    async syncGroupDetail(chatId: string) {
      this.details[chatId] = (await api().chats.get(chatId)).chat;
      void this.refreshChats();
    },

    async renameGroup(chatId: string, title: string) {
      const { chat } = await api().groups.edit(chatId, { title });
      this.details[chatId] = chat;
      void this.refreshChats();
    },

    async addGroupMembers(chatId: string, memberIds: string[]) {
      await api().groups.addMembers(chatId, memberIds);
      await this.syncGroupDetail(chatId);
    },

    async removeGroupMember(chatId: string, userId: string) {
      await api().groups.removeMember(chatId, userId);
      await this.syncGroupDetail(chatId);
    },

    /** S9a leave — self-removal drops the chat locally, no detail resync. */
    async leaveGroup(chatId: string) {
      const s = useSessionStore();
      if (s.user) await api().groups.removeMember(chatId, s.user.id);
      delete this.details[chatId];
      delete this.windows[chatId];
      void this.refreshChats();
    },

    async setMemberRights(chatId: string, userId: string, rights: MemberRights) {
      const { member } = await api().groups.setMemberRights(chatId, userId, rights);
      const chat = this.details[chatId];
      const i = chat?.members?.findIndex((m) => m.user.id === userId) ?? -1;
      if (chat?.members && i !== -1) chat.members[i] = member;
    },

    async transferOwnership(chatId: string, newOwnerId: string) {
      await api().groups.transferOwnership(chatId, newOwnerId);
      await this.syncGroupDetail(chatId);
    },

    chatTitle(c: ChatSummary): string {
      const s = useSessionStore();
      if (c.type === "direct" && c.peer?.id === s.user?.id) return "saved messages";
      return c.title ?? c.peer?.displayName ?? "chat";
    },

    /** Ensure the chat window has its newest page loaded. */
    async openChat(chatId: string) {
      this.activeChatId = chatId;
      const w = this.ensureWindow(chatId);
      if (!w.atTail && !w.loading) await this.loadTail(chatId);
      this.details[chatId] ??= (await api().chats.get(chatId)).chat;
      await this.markRead(chatId);
    },

    closeChat() {
      this.activeChatId = null;
    },

    async loadTail(chatId: string) {
      const w = this.ensureWindow(chatId);
      w.loading = true;
      try {
        const page = await this.withAuthRetry(() => api().messages.list(chatId, { limit: 50 }));
        w.messages = page.messages;
        w.nextCursor = page.nextCursor;
        w.newerCursor = page.newerCursor;
        w.atTail = !page.newerCursor;
        w.loadError = null;
      } catch {
        w.loadError = "tail";
      } finally {
        w.loading = false;
      }
    },

    async loadOlder(chatId: string) {
      const w = this.windows[chatId];
      if (!w?.nextCursor || w.loading) return;
      const before = w.nextCursor;
      w.loading = true;
      try {
        const page = await this.withAuthRetry(() =>
          api().messages.list(chatId, { limit: 50, before }),
        );
        w.messages = [...page.messages, ...w.messages];
        w.nextCursor = page.nextCursor;
        w.loadError = null;
      } catch {
        w.loadError = "older";
      } finally {
        w.loading = false;
      }
    },

    async loadNewer(chatId: string) {
      const w = this.windows[chatId];
      if (!w?.newerCursor || w.loading) return;
      const after = w.newerCursor;
      w.loading = true;
      try {
        const page = await this.withAuthRetry(() =>
          api().messages.list(chatId, { limit: 50, after }),
        );
        w.messages = [...w.messages, ...page.messages];
        w.newerCursor = page.newerCursor;
        w.atTail = !page.newerCursor;
        w.loadError = null;
      } catch {
        w.loadError = "newer";
      } finally {
        w.loading = false;
      }
    },

    /** Jump to a message by id (search hit / pinned / reply target). */
    async jumpTo(chatId: string, messageId: string) {
      const w = this.ensureWindow(chatId);
      w.loading = true;
      try {
        const page = await api().messages.list(chatId, { around: messageId, limit: 30 });
        w.messages = page.messages;
        w.nextCursor = page.nextCursor;
        w.newerCursor = page.newerCursor;
        w.atTail = !page.newerCursor;
        w.loadError = null;
      } catch {
        w.loadError = "tail";
      } finally {
        w.loading = false;
      }
    },

    async send(
      chatId: string,
      body: { text?: string; attachmentIds?: string[]; replyToMessageId?: string },
    ) {
      const session = useSessionStore();
      const me = session.user;
      const nonce = crypto.randomUUID();
      const w = this.ensureWindow(chatId);
      const optimistic: LocalMessage = {
        id: `local-${nonce}`,
        chatId,
        seq: (w.messages.at(-1)?.seq ?? 0) + 1,
        senderId: me?.id ?? "",
        text: body.text ?? null,
        clientNonce: nonce,
        sentAt: new Date().toISOString(),
        replyToMessageId: body.replyToMessageId ?? null,
        pinned: false,
        pending: true,
      };
      w.messages.push(optimistic);
      try {
        const { message } = await api().messages.send(chatId, { clientNonce: nonce, ...body });
        const i = w.messages.findIndex((m) => m.clientNonce === nonce);
        if (i !== -1) w.messages[i] = message;
        else if (!w.messages.some((m) => m.id === message.id)) w.messages.push(message);
        this.bumpSummary(chatId, message);
      } catch (e) {
        const m = w.messages.find((x) => x.clientNonce === nonce);
        if (m) {
          m.pending = false;
          m.failed = true; // surfaced on the bubble — no retry queue (FDD)
        }
        throw e;
      }
    },

    async edit(messageId: string, text: string) {
      const { message } = await api().messages.edit(messageId, text);
      this.replaceMessage(message);
    },

    async remove(messageId: string) {
      await api().messages.delete(messageId);
      this.markDeleted(messageId);
    },

    /** A retracted message keeps its place as a tombstone — content is gone. */
    markDeleted(messageId: string) {
      for (const w of Object.values(this.windows)) {
        const m = w.messages.find((x) => x.id === messageId);
        if (!m) continue;
        m.deletedAt = new Date().toISOString();
        m.text = null;
        m.attachments = [];
        m.replyToMessageId = null;
        m.pinned = false;
      }
    },

    async setMessagePinned(messageId: string, pinned: boolean) {
      const { message } = await api().messages.setPinned(messageId, pinned);
      this.replaceMessage(message);
    },

    async search(chatId: string, q: string) {
      return (await api().messages.list(chatId, { q, limit: 100 })).messages;
    },

    async pinnedMessages(chatId: string) {
      return (await api().messages.list(chatId, { pinned: true, limit: 100 })).messages;
    },

    async markRead(chatId: string) {
      const w = this.windows[chatId];
      const upTo = w?.messages.at(-1)?.seq;
      if (upTo) {
        const s = this.chatSummaries0(chatId);
        if (s) s.unreadCount = 0;
        await api().messages.markRead(chatId, upTo).catch(() => undefined);
      }
    },

    // ---------- realtime ----------

    /** Open the WS channel + subscriptions. Call after auth / on hydrate. */
    async connectRealtime() {
      if (this.wsConnected) return;
      const session = useSessionStore();
      if (!session.accessToken) return;
      this.wsConnected = true;
      const ev = api().events;
      this.unsubs.push(
        ev.onStateChange((s) => {
          this.connState = s;
          if (s === "online") {
            this.reconnectAttempt = 0;
            // a pending timer must not tear down the fresh connection
            if (this.reconnectTimer) {
              clearTimeout(this.reconnectTimer);
              this.reconnectTimer = null;
            }
          }
          if (s === "offline" && this.wsConnected) this.scheduleReconnect();
        }),
        ev.on("presence.snapshot", (e) => {
          for (const id of (e.data.onlineUserIds ?? [])) this.online[id] = true;
        }),
        ev.on("presence", (e) => {
          this.online[e.data.userId] = e.data.status === "online";
        }),
        ev.on("typing", (e) => {
          const t = (this.typing[e.data.chatId] ??= {});
          t[e.data.userId] = e.data.until;
        }),
        ev.on("message.new", (e) => this.onMessageNew(e.data)),
        ev.on("message.edited", (e) => this.replaceMessage(e.data)),
        ev.on("message.pinned", (e) => this.setPinnedFlag(e.data.messageId, true)),
        ev.on("message.unpinned", (e) => this.setPinnedFlag(e.data.messageId, false)),
        ev.on("message.deleted", (e) => this.markDeleted(e.data.messageId)),
        ev.on("receipt.read", (e) => {
          if (e.data.userId !== session.user?.id) {
            this.peerReadSeq[e.data.chatId] = Math.max(
              this.peerReadSeq[e.data.chatId] ?? 0,
              e.data.upToSeq,
            );
          }
        }),
        ev.on("chat.new", (e) => {
          this.details[e.data.chat.id] = e.data.chat;
          void this.refreshChats();
        }),
        ev.on("chat.updated", (e) => {
          this.details[e.data.chat.id] = e.data.chat;
          void this.refreshChats();
        }),
        ev.on("contact.request", (e) =>
          useContactsStore().onContactRequest(e.data.user, e.data.createdAt),
        ),
        ev.on("contact.accepted", (e) => useContactsStore().onContactAccepted(e.data.user)),
        ev.on("contact.request.withdrawn", (e) =>
          useContactsStore().onRequestWithdrawn(e.data.userId),
        ),
        ev.on("contact.request.resolved", (e) =>
          useContactsStore().onRequestResolved(e.data.userId),
        ),
        ev.on("contact.removed", (e) => useContactsStore().onContactRemoved(e.data.userId)),
        ev.on("group.invite", (e) => this.onGroupInvite(e.data.invite)),
        ev.on("group.invite.resolved", (e) => this.onGroupInviteResolved(e.data.chatId)),
        ev.on("user.updated", (e) => {
          useContactsStore().onUserUpdated(e.data.user);
          this.onUserUpdated(e.data.user);
        }),
        ev.on("resync.required", () => void this.resyncFromServer()),
        ev.on("session.revoked", () => void this.handleSessionRevoked()),
      );
      await ev.connect(session.accessToken);
    },

    disconnectRealtime() {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      for (const u of this.unsubs) u();
      this.unsubs = [];
      api().events.disconnect();
      this.wsConnected = false;
    },

    /** Replay gap / evicted history: drop local windows, refetch truth. */
    async resyncFromServer() {
      this.windows = {};
      await this.refreshChats();
      const contacts = useContactsStore();
      if (contacts.loaded) await contacts.refresh().catch(() => undefined);
      if (this.invitesLoaded) await this.refreshInvites();
      if (this.activeChatId) {
        const id = this.activeChatId;
        this.activeChatId = null;
        await this.openChat(id).catch(() => undefined);
      }
    },

    /**
     * Profile edit by a known user — patch every cached User reference
     * (direct-chat peers, group rosters). Message rows hold senderId
     * only, nothing to rewrite there.
     */
    onUserUpdated(user: User) {
      for (const s of this.chats) {
        if (s.peer?.id === user.id) s.peer = user;
      }
      for (const d of Object.values(this.details)) {
        if (d.peer?.id === user.id) d.peer = user;
        for (const m of d.members ?? []) {
          if (m.user.id === user.id) m.user = user;
        }
      }
    },

    /**
     * Full local teardown — drop every cached slice (chats, windows,
     * rosters, contacts) before the session itself resets. Logout and
     * session.revoked both route here so a second account on the same
     * page never sees the previous owner's data.
     */
    teardown() {
      this.disconnectRealtime();
      useContactsStore().$reset();
      this.$reset();
    },

    /** The server killed this session — local logout (REST would 401). */
    async handleSessionRevoked() {
      this.teardown();
      await useSessionStore()
        .logout()
        .catch(() => undefined);
    },

    scheduleReconnect() {
      if (this.reconnectTimer || !this.wsConnected) return;
      const delay = Math.min(1000 * 2 ** this.reconnectAttempt, 15_000);
      this.reconnectAttempt += 1;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        void this.attemptReconnect();
      }, delay);
    },

    async attemptReconnect() {
      const session = useSessionStore();
      if (!this.wsConnected || !session.accessToken) return;
      try {
        await api().events.connect(session.accessToken);
        return;
      } catch {
        // expired access token — rotate the pair, then dial once more
      }
      try {
        await session.refreshTokens();
        await api().events.connect(session.accessToken);
      } catch (e) {
        // refresh token rejected → the whole session is dead, stop retrying
        if (e instanceof ApiRequestError && e.status === 401) {
          await this.handleSessionRevoked();
          return;
        }
        this.scheduleReconnect();
      }
    },

    onMessageNew(message: Message) {
      const w = this.windows[message.chatId];
      if (w) {
        // own send: WS can beat the REST response — the optimistic
        // local-<nonce> bubble shares clientNonce, upgrade it in place
        // instead of appending a duplicate
        const byNonce =
          message.clientNonce != null &&
          w.messages.findIndex((m) => m.clientNonce === message.clientNonce);
        if (typeof byNonce === "number" && byNonce !== -1) {
          w.messages[byNonce] = message;
        } else if (w.atTail && !w.messages.some((m) => m.id === message.id)) {
          // window mode (after an `around` jump): keep newerCursor intact —
          // the "jump to latest" affordance stays reachable.
          w.messages.push(message);
        }
      }
      this.bumpSummary(message.chatId, message);
    },

    bumpSummary(chatId: string, message: Message) {
      const s = this.chatSummaries0(chatId);
      if (s) {
        s.lastMessage = message;
        s.lastActivityAt = message.sentAt;
        const session = useSessionStore();
        if (message.senderId !== session.user?.id && chatId !== this.activeChatId) {
          s.unreadCount += 1;
        }
      }
      this.chats = sortChats(this.chats);
    },

    setPinnedFlag(messageId: string, pinned: boolean) {
      for (const w of Object.values(this.windows)) {
        const m = w.messages.find((x) => x.id === messageId);
        if (m) m.pinned = pinned;
      }
    },

    replaceMessage(m: Message) {
      const w = this.windows[m.chatId];
      // a changed pin (or a message outside the window) tells the pinned bar
      // to reload; pinned messages may be older than the loaded window
      const before = w?.messages.find((x) => x.id === m.id);
      if (!before || !!before.pinned !== !!m.pinned) this.pinRevision++;
      if (!w) return;
      const i = w.messages.findIndex((x) => x.id === m.id);
      if (i !== -1) w.messages[i] = m;
      const s = this.chatSummaries0(m.chatId);
      if (s?.lastMessage?.id === m.id) s.lastMessage = m;
    },

    ensureWindow(chatId: string): ChatWindow {
      return (this.windows[chatId] ??= emptyWindow());
    },

    chatSummaries0(chatId: string): ChatSummary | undefined {
      return this.chats.find((c) => c.id === chatId);
    },
  },
});

/** Contract ordering: pinned first, then lastActivityAt desc. */
export function sortChats(chats: ChatSummary[]): ChatSummary[] {
  return [...chats].sort(
    (a, b) =>
      Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
      b.lastActivityAt.localeCompare(a.lastActivityAt),
  );
}

/** Group consecutive same-sender messages into visual series. */
export function toSeries(messages: LocalMessage[]): LocalMessage[][] {
  const out: LocalMessage[][] = [];
  for (const m of messages) {
    const prev = out.at(-1);
    const last = prev?.at(-1);
    if (
      prev &&
      last &&
      m.kind !== "system" &&
      last.kind !== "system" &&
      last.senderId === m.senderId &&
      new Date(m.sentAt).getTime() - new Date(last.sentAt).getTime() < SERIES_GAP_MS
    ) {
      prev.push(m);
    } else {
      out.push([m]);
    }
  }
  return out;
}

/** Day-separator label between two messages, or null. */
export function dayChanged(prev: Message | undefined, cur: Message): boolean {
  if (!prev) return true;
  return prev.sentAt.slice(0, 10) !== cur.sentAt.slice(0, 10);
}
