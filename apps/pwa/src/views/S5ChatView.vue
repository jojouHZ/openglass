// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only
<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ArrowLeft, MoreHorizontal } from "lucide-vue-next";

import type { LocalMessage } from "@openglass/core";
import {
  ApiRequestError,
  api,
  canEdit,
  dayChanged,
  systemText,
  toSeries,
  useChatsStore,
  useContactsStore,
  useSessionStore,
} from "@openglass/core";

import type { PrivateSessionView, VerificationView } from "@openglass/core/private/remote";

import type { StagedAttachment } from "../components/chat/attachment";
import { MAX_ATTACHMENT } from "../components/chat/attachment";
import AttachmentView from "../components/chat/AttachmentView.vue";
import Composer from "../components/chat/Composer.vue";
import Avatar from "../components/ui/Avatar.vue";
import ChatSearch from "../components/chat/ChatSearch.vue";
import MessageMenu from "../components/chat/MessageMenu.vue";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import { injectPrivateRemote } from "../privateRemote";

const route = useRoute();
const router = useRouter();
const chats = useChatsStore();
const contacts = useContactsStore();
const session = useSessionStore();

// Private layer (pwa-dev only): the env flag is statically replaced, so
// in the mvp build this entire branch — imports included — is dead code
// and the private chunk never enters the bundle graph.
const privateEnabled = import.meta.env.VITE_PRIVATE_MODULE === "1";
const PrivateInviteCard = privateEnabled
  ? defineAsyncComponent(
      () => import("../components/private/PrivateInviteCard.vue"),
    )
  : null;
const DeviceVerification = privateEnabled
  ? defineAsyncComponent(() => import("../components/private/DeviceVerification.vue"))
  : null;
const PrivateChatSurface = privateEnabled
  ? defineAsyncComponent(() => import("../components/private/PrivateChatSurface.vue"))
  : null;
const PrivateSwitch = privateEnabled
  ? defineAsyncComponent(() => import("../components/private/PrivateSwitch.vue"))
  : null;
const PrivateStarter = privateEnabled
  ? defineAsyncComponent(() => import("../components/private/PrivateStarter.vue"))
  : null;
// the private look (palette, mask pattern) exists only while an invite is
// out or a session is live — never before, never as a user setting
const privateLayer = ref(false);
const startOpen = ref(false);
const lockHint = ref(false);
const verificationOpen = ref(false);
const verification = shallowRef<VerificationView | null>(null);

const chatId = computed(() => String(route.params.chatId));
const chat = computed(() => chats.chats.find((c) => c.id === chatId.value));
const title = computed(() => (chat.value ? chats.chatTitle(chat.value) : "chat"));
const win = computed(() => chats.window(chatId.value));
const series = computed(() => toSeries(win.value.messages));
const dayLabels = computed(() => {
  const out: string[] = [];
  series.value.forEach((s, i) => {
    const prevSeries = series.value[i - 1];
    const prev = prevSeries?.at(-1);
    out.push(dayChanged(prev, s[0]!) ? fmtDay(s[0]!.sentAt) : "");
  });
  return out;
});
const peer = computed(() => (chat.value?.type === "direct" ? chat.value.peer : null));

// consent outlives the chat: once the pair is no longer mutual the server
// refuses new messages (history stays readable) — mirror it in the UI.
// Decided from the loaded contact list, or from the server's own 403
// (`not_contacts`) when the list is stale or failed to load.
const frozenByServer = ref(false);
const notContacts = computed(
  () =>
    !!peer.value &&
    peer.value.id !== session.user?.id &&
    (frozenByServer.value || (contacts.loaded && !contacts.isContact(peer.value.id))),
);
watch(
  () => (peer.value ? contacts.isContact(peer.value.id) : false),
  (is) => {
    if (is) frozenByServer.value = false; // reconnected
  },
);

const systemLine = (m: LocalMessage) =>
  systemText(m, session.user?.id, peer.value?.displayName ?? "your contact");

// Header title tap → group manage / peer profile (saved-messages: none).
const headerTarget = computed(() => {
  if (chat.value?.type === "group")
    return { name: "s9a-group-manage", params: { chatId: chatId.value } };
  if (peer.value && peer.value.id !== session.user?.id)
    return { name: "s7-contact-profile", params: { userId: peer.value.id } };
  return null;
});

// the host never touches the private store — only the remote facade's
// snapshot of this peer's session (null in the mvp build)
const privateRemote = injectPrivateRemote();
const privSession = shallowRef<PrivateSessionView | null>(null);
const confirmEnd = ref(false);
// after the private pane collapses the end note belongs to the public
// layer — the surface itself unmounts, so it can't render its own card
const privateEnded = ref<{ messages: number } | null>(null);
let stopPrivateWatch: (() => void) | null = null;
// ?layer=private (from the contact profile) asks to start private mode: the
// start sheet opens once, as soon as the device is verified
let wantStart = false;
watch(verification, (v) => {
  if (wantStart && v?.state === "verified") {
    wantStart = false;
    startOpen.value = true;
  }
});
watch(
  () => (privateEnabled ? peer.value?.id : undefined),
  (peerId) => {
    stopPrivateWatch?.();
    stopPrivateWatch = null;
    privSession.value = null;
    privateEnded.value = null;
    verification.value = null;
    // a deep intent (?layer=private, e.g. from the contact profile) opens
    // the private layer once; the URL stays the chat's own
    privateLayer.value = false;
    wantStart = privateEnabled && route.query.layer === "private" && !!peerId;
    // ?verify=1 (e.g. from the contact profile cue) opens the device
    // ritual straight away instead of the private layer
    verificationOpen.value =
      privateEnabled && route.query.verify === "1" && !!peerId;
    // the intent is consumed: drop it from the URL so Back never returns to
    // the verification screen
    if (verificationOpen.value) {
      void router.replace({ query: { ...route.query, verify: undefined } });
    }
    if (peerId && privateRemote) {
      const stopSession = privateRemote.watchSession(peerId, (v) => (privSession.value = v));
      const stopVerification = privateRemote.watchVerification(peerId, (v) => (verification.value = v));
      stopPrivateWatch = () => { stopSession(); stopVerification(); };
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => stopPrivateWatch?.());
watch(privSession, (current, previous) => {
  if (!current && previous) {
    privateLayer.value = false;
    if (previous.status !== "inviting" && previous.status !== "incoming") {
      privateEnded.value = { messages: previous.messages.length };
    }
  } else if (current) {
    privateEnded.value = null;
    // a live session is never "behind" the public layer: coming back to the
    // chat (or the session starting from the card) shows it
    if (privateEnabled && (current.status === "exchanging" || current.status === "verified")) {
      privateLayer.value = true;
    }
  }
}, { immediate: true });
const typing = computed(() => chats.typingIn(chatId.value));
const offline = computed(() => chats.connState !== "online");
const peerReadSeq = computed(() => chats.peerReadSeq[chatId.value] ?? 0);

const subtitle = computed(() => {
  if (typing.value) return "typing…";
  if (privateLayer.value) return "private · ephemeral";
  if (chat.value?.type === "group") {
    const n = chats.details[chatId.value]?.members?.length;
    // detail still loading / fetch failed — show nothing over a false 0
    return n != null ? `${n} members` : "";
  }
  if (peer.value?.id === session.user?.id) return "saved messages";
  return chats.isOnline(peer.value?.id) ? "online" : "last seen recently";
});

const scrollEl = ref<HTMLElement>();
const initialScrollDone = ref(false);
const highlightId = ref<string | null>(null);

// --- scroll: anchor bottom on first load, preserve on prepend ---
let restoring = false;
function onScroll() {
  const el = scrollEl.value;
  if (!el || restoring) return;
  if (el.scrollTop < 40 && win.value.nextCursor && !win.value.loading) {
    void loadOlder();
  }
}

async function loadOlder() {
  const el = scrollEl.value;
  const prevH = el?.scrollHeight ?? 0;
  const prevT = el?.scrollTop ?? 0;
  await chats.loadOlder(chatId.value);
  await nextTick();
  if (el) {
    restoring = true;
    el.scrollTop = el.scrollHeight - prevH + prevT;
    requestAnimationFrame(() => (restoring = false));
  }
}

/** Manual retry — the failed direction lives on the window's loadError. */
function retryLoad() {
  const dir = win.value.loadError;
  if (dir === "newer") return chats.loadNewer(chatId.value);
  if (dir === "older") return loadOlder();
  return chats.loadTail(chatId.value);
}

async function scrollToBottom() {
  await nextTick();
  if (scrollEl.value) scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
}

// --- composer ---
const replyTo = ref<LocalMessage | null>(null);
const editing = ref<LocalMessage | null>(null);
const staged = ref<StagedAttachment | null>(null);
/** send / pin / delete / search failures all land on this strip */
const actionError = ref("");

/** Every chat action surfaces its failure — nothing fails silently. */
async function chatAction(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch {
    actionError.value = `${label} failed — try again`;
  }
}

async function stageFile(f: File) {
  if (privateLayer.value || verificationOpen.value) return;
  if (f.size > MAX_ATTACHMENT) {
    staged.value = {
      fileName: f.name,
      sizeBytes: f.size,
      error: "exceeds 25 mb limit",
    };
    return;
  }
  staged.value = { fileName: f.name, sizeBytes: f.size };
  try {
    const { attachment } = await api().messages.uploadAttachment(chatId.value, f);
    if (!staged.value) return; // strip cancelled mid-upload
    staged.value = { ...staged.value, attachmentId: attachment.id };
  } catch (e) {
    if (!staged.value) return;
    staged.value = {
      ...staged.value,
      error: "upload failed",
    };
  }
}

async function onSend(text: string) {
  if (privateLayer.value || verificationOpen.value) return;
  actionError.value = "";
  try {
    if (editing.value) {
      await chats.edit(editing.value.id, text);
      editing.value = null;
      return;
    }
    await chats.send(chatId.value, {
      text: text || undefined,
      attachmentIds: staged.value?.attachmentId ? [staged.value.attachmentId] : undefined,
      replyToMessageId: replyTo.value?.id,
    });
    replyTo.value = null;
    staged.value = null;
    await scrollToBottom();
  } catch (e) {
    const reason =
      e instanceof ApiRequestError && e.status === 403 ? e.apiError.details?.reason : undefined;
    if (reason === "not_contacts") {
      frozenByServer.value = true;
      actionError.value = "you're no longer contacts — sending is off";
    } else if (reason === "edit_window_closed") {
      actionError.value = "the edit window has closed — delete the message and send a new one";
      editing.value = null;
    } else {
      actionError.value = "send failed — message marked";
    }
  }
}

function cancelStrip() {
  replyTo.value = null;
  editing.value = null;
  staged.value = null;
}

// --- message menu ---
const menu = ref<{ m: LocalMessage; x: number; y: number } | null>(null);

// party/raid rights — UI gate only, the server enforces
const myMember = computed(() => chats.myMember(chatId.value));
const canPinMsg = computed(
  () =>
    chat.value?.type !== "group" ||
    myMember.value?.role === "owner" ||
    !!myMember.value?.rights?.pinMessages,
);
function canDeleteMsg(m: LocalMessage) {
  if (m.senderId === session.user?.id) return true;
  return myMember.value?.role === "owner" || !!myMember.value?.rights?.deleteMessages;
}
let lpTimer: ReturnType<typeof setTimeout> | null = null;

// system lines and tombstones have no actions
const inert = (m: LocalMessage) => m.kind === "system" || !!m.deletedAt;
function openMenu(m: LocalMessage, e: MouseEvent) {
  if (inert(m)) return;
  menu.value = { m, x: e.clientX, y: e.clientY };
}
function longPressStart(m: LocalMessage, e: PointerEvent) {
  if (inert(m)) return;
  lpTimer = setTimeout(() => (menu.value = { m, x: e.clientX, y: e.clientY }), 500);
}
function longPressEnd() {
  if (lpTimer) clearTimeout(lpTimer);
  lpTimer = null;
}

function copyText(m: LocalMessage) {
  if (!m.text) return;
  navigator.clipboard
    ?.writeText(m.text)
    .catch(() => (actionError.value = "copy failed"));
}

// --- header menu / search / pinned ---
const headMenu = ref(false);
const searchOpen = ref(false);
const searchResults = ref<LocalMessage[]>([]);
const searchIdx = ref(0);
const pinned = ref<LocalMessage[]>([]);
const pinnedBarHidden = ref(false);
const pinnedShown = computed(() => (!pinnedBarHidden.value ? pinned.value.at(-1) : undefined));

async function onSearchQuery(q: string) {
  if (!q) {
    searchResults.value = [];
    return;
  }
  try {
    searchResults.value = await chats.search(chatId.value, q);
  } catch {
    searchResults.value = [];
    actionError.value = "search failed — try again";
    return;
  }
  searchIdx.value = 0;
  await focusResult();
}

async function focusResult() {
  const m = searchResults.value[searchIdx.value];
  if (!m) return;
  await chats.jumpTo(chatId.value, m.id);
  highlightId.value = m.id;
  await nextTick();
  scrollEl.value
    ?.querySelector(`[data-mid="${m.id}"]`)
    ?.scrollIntoView({ block: "center" });
}

const stepSearch = async (d: number) => {
  const n = searchResults.value.length;
  if (!n) return;
  searchIdx.value = (searchIdx.value + d + n) % n;
  await focusResult();
};

async function openPinned() {
  if (!pinnedShown.value) return;
  await chats.jumpTo(chatId.value, pinnedShown.value.id);
  highlightId.value = pinnedShown.value.id;
}

const switchState = computed<"locked" | "ready" | "active">(() =>
  privateLayer.value ? "active" : verification.value?.state === "verified" ? "ready" : "locked",
);

function onPrivateToggle() {
  const p = peer.value;
  if (!p || notContacts.value) return;
  verificationOpen.value = false;
  searchOpen.value = false;
  menu.value = null;
  if (switchState.value === "locked") {
    // a lock explains itself before it asks for the ritual
    lockHint.value = true;
    return;
  }
  if (switchState.value === "ready") {
    // one action: the start sheet's button sends the invite
    startOpen.value = true;
    return;
  }
  // rule 3: turning the layer off ends the session — there is no
  // "back to public while private runs" state. A live session asks first,
  // exactly like "Burn session"; a pending invite is just withdrawn.
  if (privSession.value && privateRemote) {
    if (privSession.value.status === "exchanging" || privSession.value.status === "verified") {
      confirmEnd.value = true;
      return;
    }
    privateRemote.burn(privSession.value.sessionId);
  } else if (privateRemote) {
    privateRemote.cancelInvite(p.id);
  }
  privateLayer.value = false;
}

/** the invite is out (or accepted): the private look begins */
function enterLayer() {
  startOpen.value = false;
  privateLayer.value = true;
}

function endSession() {
  confirmEnd.value = false;
  if (privSession.value && privateRemote) privateRemote.burn(privSession.value.sessionId);
  privateLayer.value = false;
  verificationOpen.value = false;
  searchOpen.value = false;
  menu.value = null;
}

function openVerification() {
  lockHint.value = false;
  privateLayer.value = false;
  verificationOpen.value = true;
}

async function toggleChatPin() {
  headMenu.value = false;
  try {
    if (chat.value) await api().chats.setPinned(chatId.value, !chat.value.pinned);
    await chats.refreshChats();
  } catch {
    actionError.value = "pin failed — try again";
  }
}

function senderTag(m: LocalMessage) {
  return chats.details[chatId.value]?.members?.find((x) => x.user.id === m.senderId)?.user.tag;
}

function senderName(m: LocalMessage) {
  if (chat.value?.type !== "group" || m.senderId === session.user?.id) return "";
  return (
    chats.details[chatId.value]?.members?.find(
      (x) => x.user.id === m.senderId,
    )?.user.displayName ?? ""
  );
}

function tickClass(m: LocalMessage) {
  if (m.senderId !== session.user?.id) return "";
  if (m.failed) return "text-danger";
  if (m.pending) return "text-muted";
  return m.seq <= peerReadSeq.value ? "text-accent" : "text-muted";
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

const notFound = ref(false);

async function enterChat() {
  notFound.value = false;
  if (!contacts.loaded) void contacts.refresh().catch(() => undefined);
  await chats.refreshChats();
  await chats.connectRealtime().catch(() => undefined);
  try {
    await chats.openChat(chatId.value);
  } catch (e) {
    // 404 = deleted chat / membership revoked — a product state, not a typo
    if (e instanceof ApiRequestError && e.status === 404) {
      notFound.value = true;
      return;
    }
    console.warn("[s5] openChat failed", e);
  }
  pinned.value = await chats.pinnedMessages(chatId.value).catch(() => []);
  await scrollToBottom();
  initialScrollDone.value = true;
}

onMounted(enterChat);

// same component instance is reused when chatId changes — reset + reload
watch(chatId, async () => {
  cancelStrip();
  headMenu.value = false;
  searchOpen.value = false;
  searchResults.value = [];
  highlightId.value = null;
  pinnedBarHidden.value = false;
  await enterChat();
});

onBeforeUnmount(() => chats.closeChat());

// own appended message → keep bottom pinned
watch(
  () => win.value.messages.length,
  async (n, o) => {
    if (!initialScrollDone.value || n <= (o ?? 0)) return;
    const last = win.value.messages.at(-1);
    const el = scrollEl.value;
    const nearBottom = el && el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (last?.senderId === session.user?.id || nearBottom) await scrollToBottom();
  },
);

// mark incoming read while chat is open
watch(
  () => win.value.messages.at(-1)?.seq,
  (seq, old) => {
    if (seq && seq !== old) void chats.markRead(chatId.value);
  },
);
</script>

<template>
  <!-- valid path, gone entity: deleted chat / revoked membership -->
  <main v-if="notFound" class="grid h-full place-items-center px-6" data-testid="not-found">
    <div class="flex flex-col items-center gap-3 text-center">
      <div class="text-body text-ink">chat not found</div>
      <div class="text-meta text-muted">it was deleted or you're no longer a member</div>
      <button
        class="mt-1 h-11 rounded-pill bg-primary px-6 text-msg text-primary-foreground"
        @click="router.push({ name: 's4-chat-list' })"
      >
        back to chats
      </button>
    </div>
  </main>

  <!-- h-full + overflow-hidden: the header and composer stay pinned;
       only the messages layer scrolls (flex child needs min-h-0) -->
  <main
    v-else
    class="relative flex h-full flex-col overflow-hidden"
    :class="{ 'private-mode': privateLayer, 'pv-pattern': privateLayer }"
  >
    <!-- header -->
    <div class="flex items-center gap-3 border-b border-line bg-card px-4 pb-3 pt-8">
      <button class="grid size-11 place-items-center text-ink" aria-label="back" @click="router.push({ name: 's4-chat-list' })">
        <ArrowLeft class="size-5" :stroke-width="1.75" />
      </button>
      <button
        v-if="chat?.type === 'direct' && peer && peer.id !== session.user?.id"
        class="grid size-11 shrink-0 place-items-center rounded-full"
        aria-label="open profile"
        data-testid="peer-avatar"
        @click="router.push({ name: 's7-contact-profile', params: { userId: peer.id } })"
      >
        <Avatar :name="title" :tag="peer.tag" class="!size-10" />
      </button>
      <button
        v-else-if="chat?.type === 'group'"
        class="grid size-11 shrink-0 place-items-center rounded-full"
        aria-label="group settings"
        data-testid="group-avatar"
        @click="router.push({ name: 's9a-group-manage', params: { chatId } })"
      >
        <Avatar :name="title" class="!size-10" />
      </button>
      <Avatar v-else :name="title" class="!size-10" />
      <component
        :is="headerTarget ? 'button' : 'div'"
        class="min-h-11 min-w-0 flex-1 text-left"
        @click="headerTarget && router.push(headerTarget)"
      >
        <div class="truncate text-name font-semibold text-ink">{{ title }}</div>
        <div class="truncate text-sub" :class="typing ? 'text-primary' : 'text-muted'">
          {{ subtitle }}
        </div>
      </component>
      <component
        :is="PrivateSwitch"
        v-if="PrivateSwitch && peer && peer.id !== session.user?.id"
        :state="switchState"
        :disabled="notContacts"
        @press="onPrivateToggle"
      />
      <button class="grid size-11 place-items-center text-muted" aria-label="chat menu" @click="headMenu = !headMenu">
        <MoreHorizontal class="size-5" :stroke-width="1.75" />
      </button>
    </div>

    <!-- header dropdown -->
    <div v-if="headMenu" class="absolute right-6 top-20 z-40 w-40 rounded-card border border-line bg-bg py-2 shadow-lg">
      <button
        class="block w-full px-4 py-2 text-left text-msg text-body hover:bg-canvas"
        @click="(headMenu = false), (searchOpen = true)"
      >
        search
      </button>
      <button
        class="block w-full px-4 py-2 text-left text-msg text-body hover:bg-canvas"
        @click="toggleChatPin"
      >
        {{ chat?.pinned ? "unpin chat" : "pin chat" }}
      </button>
    </div>
    <div v-if="headMenu" class="fixed inset-0 z-30" @click="headMenu = false" />

    <!-- private invite / live-session card (pwa-dev only) -->
    <component
      :is="PrivateInviteCard"
      v-if="PrivateInviteCard && !privateLayer && peer && peer.id !== session.user?.id"
      :peer-id="peer.id"
      :chat-id="chatId"
      @verify="enterLayer"
      @verify-device="openVerification"
      @open="enterLayer"
    />

    <component
      :is="DeviceVerification"
      v-if="DeviceVerification && verificationOpen && peer"
      :key="peer.id"
      :peer-id="peer.id"
      :peer-name="peer.displayName"
      @confirmed="verificationOpen = false"
      @cancel="verificationOpen = false"
    />

    <div class="flex min-h-0 flex-1 flex-col">
    <ChatSearch
      v-if="searchOpen"
      :total="searchResults.length"
      :current="searchIdx"
      @query="onSearchQuery"
      @prev="stepSearch(-1)"
      @next="stepSearch(1)"
      @close="(searchOpen = false), (searchResults = []), (highlightId = null)"
    />

    <!-- offline banner (static state — no outbox) -->
    <div
      v-if="offline"
      class="flex items-center gap-2 bg-soft px-6 py-2 text-meta text-body"
      data-testid="offline-banner"
    >
      <svg viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 20h.01M8.5 16.429a5 5 0 0 1 7 0M5 12.859a10 10 0 0 1 5.17-2.69M19 12.859a10 10 0 0 0-2.007-1.523M2 8.82a15 15 0 0 1 4.177-2.643M22 8.82a15 15 0 0 0-11.288-3.764m0 0L2 2l20 20" />
      </svg>
      offline — composer disabled
    </div>

    <div
      v-if="privateEnded"
      class="flex items-center gap-2 bg-pv px-6 py-2 text-meta text-pv-fg"
      data-testid="private-ended"
    >
      <span class="flex-1">private session ended · {{ privateEnded.messages }} message{{ privateEnded.messages === 1 ? "" : "s" }} erased</span>
      <button class="grid size-11 place-items-center" aria-label="dismiss" @click="privateEnded = null">✕</button>
    </div>
    <div
      v-if="notContacts && peer"
      class="flex items-center gap-2 bg-soft px-6 py-2 text-meta text-body"
      data-testid="not-contacts-banner"
    >
      <span class="flex-1">
        messaging is off — you're no longer contacts with {{ peer.displayName }}
      </span>
      <button
        class="text-accent"
        data-testid="not-contacts-profile"
        @click="router.push({ name: 's7-contact-profile', params: { userId: peer.id } })"
      >
        profile
      </button>
    </div>

    <!-- pinned bar -->
    <button
      v-if="pinnedShown"
      class="flex w-full items-center gap-3 border-b border-line px-6 py-2 text-left"
      data-testid="pinned-bar"
      @click="openPinned"
    >
      <svg viewBox="0 0 24 24" class="size-4 shrink-0 text-accent" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
      </svg>
      <span class="min-w-0 flex-1 truncate text-msg text-body">
        <span class="text-accent">{{ senderName(pinnedShown) || title }}</span><br />
        {{ pinnedShown.text }}
      </span>
      <span class="p-1 text-muted" @click.stop="pinnedBarHidden = true">✕</span>
    </button>

    <!-- messages -->
    <div ref="scrollEl" class="min-h-0 flex-1 overflow-y-auto px-6 py-4" data-testid="msg-scroll" @scroll="onScroll">
      <div v-if="win.loading && !win.messages.length" class="py-8 text-center text-meta text-muted">
        loading…
      </div>
      <div
        v-else-if="win.loadError && !win.messages.length"
        class="py-8 text-center"
        data-testid="history-error"
      >
        <div class="text-meta text-danger">couldn't load messages</div>
        <button
          class="mt-1 text-meta text-accent"
          data-testid="history-retry"
          @click="chats.loadTail(chatId)"
        >
          retry
        </button>
      </div>
      <div v-if="win.loadError && win.messages.length" class="pb-2 text-center">
        <button
          class="text-meta text-danger"
          data-testid="history-retry"
          @click="retryLoad"
        >
          couldn't load — retry
        </button>
      </div>
      <div v-else-if="win.nextCursor" class="pb-2 text-center">
        <button class="min-h-11 px-4 text-meta text-accent" data-testid="load-older" @click="loadOlder">
          load earlier
        </button>
      </div>
      <div v-if="!win.atTail && win.newerCursor" class="sticky bottom-2 pb-2 text-center">
        <button
          class="rounded-pill bg-primary px-4 py-1 text-meta text-primary-foreground"
          data-testid="load-newer"
          @click="chats.loadNewer(chatId)"
        >
          jump to latest
        </button>
      </div>

      <template v-for="(s, si) in series" :key="s[0]!.id">
        <div v-if="dayLabels[si]" class="flex justify-center py-3" data-testid="day-label">
          <span class="rounded-pill bg-soft px-3 py-1 text-sub font-medium text-muted">{{ dayLabels[si] }}</span>
        </div>
        <div class="mb-4 flex flex-col gap-1" :class="s[0]!.senderId === session.user?.id ? 'items-end' : 'items-start'">
          <div
            v-for="(m, mi) in s"
            :key="m.id"
            class="flex w-full"
            :class="[
              m.kind === 'system'
                ? 'justify-center'
                : m.senderId === session.user?.id
                  ? 'justify-end'
                  : 'justify-start',
              highlightId === m.id ? '-mx-6 bg-soft px-6 py-0.5' : '',
            ]"
          >
          <div
            v-if="m.kind === 'system'"
            :data-mid="m.id"
            class="my-1 max-w-[90%] rounded-card bg-soft px-4 py-2 text-center text-meta text-muted"
            data-testid="system-line"
          >
            {{ systemLine(m) }}
          </div>
          <div
            v-else
            :data-mid="m.id"
            class="flex max-w-[80%] items-end gap-2"
            @contextmenu.prevent="openMenu(m, $event)"
            @pointerdown="longPressStart(m, $event)"
            @pointerup="longPressEnd"
            @pointerleave="longPressEnd"
          >
            <Avatar
              v-if="s[0]!.senderId !== session.user?.id && chat?.type === 'group'"
              :name="senderName(m) || '?'"
              :tag="senderTag(m)"
              class="!size-7"
              :class="mi === s.length - 1 ? 'opacity-100' : 'opacity-0'"
            />
            <div
              class="rounded-card px-3 py-2 text-msg"
              :class="[
                m.senderId === session.user?.id
                  ? 'bg-bubble-own text-own-fg ' + (mi === s.length - 1 ? 'rounded-br-sm' : '')
                  : 'border border-line bg-bubble-in text-in-fg ' + (mi === s.length - 1 ? 'rounded-bl-sm' : ''),
                m.failed ? 'outline outline-1 outline-danger' : '',
                highlightId === m.id ? 'ring-2 ring-accent' : '',
                m.pending ? 'opacity-70' : '',
              ]"
            >
              <div v-if="mi === 0 && senderName(m) && chat?.type === 'group'" class="text-sender font-semibold text-primary">
                {{ senderName(m) }}
              </div>
              <div v-if="m.replyToMessageId" class="mb-1 border-l-2 border-accent pl-2 text-sub opacity-80">
                reply
              </div>
              <div
                v-if="m.deletedAt"
                class="italic opacity-70"
                data-testid="tombstone"
              >
                message deleted
              </div>
              <div v-else-if="m.text" class="whitespace-pre-wrap break-words">{{ m.text }}</div>
              <div v-if="!m.deletedAt && m.attachments?.length" class="mt-1 flex flex-col gap-1">
                <AttachmentView v-for="a in m.attachments" :key="a.id" :att="a" />
              </div>
              <div class="mt-0.5 flex items-center justify-end gap-1 text-meta opacity-70">
                <span v-if="m.editedAt && !m.deletedAt" class="text-micro">edited</span>
                <span>{{ fmtTime(m.sentAt) }}</span>
                <span v-if="m.senderId === session.user?.id" :class="tickClass(m)" data-testid="msg-state">
                  <svg v-if="m.failed" viewBox="0 0 24 24" class="size-3.5" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" />
                  </svg>
                  <svg v-else-if="m.pending" viewBox="0 0 24 24" class="size-3.5 animate-spin" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M12 2v4M18 12h4M12 18v4M2 12h4" />
                  </svg>
                  <svg v-else-if="m.seq <= peerReadSeq" viewBox="0 0 24 24" class="size-3.5" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M18 6 7 17l-5-5" /><path d="m22 10-7.5 7.5L13 16" />
                  </svg>
                  <svg v-else viewBox="0 0 24 24" class="size-3.5" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                </span>
              </div>
            </div>
          </div>
          </div>
        </div>
      </template>
      <!-- private segment: appended to the SAME timeline — private
           messages never enter the chats store or /messages history;
           they are rendered straight from the remote snapshot -->
      <template v-if="privateLayer">
        <div v-if="privSession" class="flex items-center gap-3 py-3" data-testid="private-divider">
          <span class="h-px flex-1 bg-line" />
          <span class="rounded-pill bg-pv px-3 py-1 text-sub font-medium text-pv-fg">
            private session · verified — erased on close
          </span>
          <span class="h-px flex-1 bg-line" />
        </div>
        <div data-testid="priv-scroll">
          <div
            v-if="!privSession?.messages.length"
            class="py-4 text-center text-meta text-muted"
            data-testid="priv-empty"
          >
            no private messages — nothing is saved
          </div>
          <div
            v-for="message in privSession?.messages ?? []"
            :key="message.id"
            class="mb-2 flex"
            :class="message.fromMe ? 'justify-end' : 'justify-start'"
          >
            <div
              class="max-w-[80%] whitespace-pre-wrap break-words rounded-card px-3 py-2 text-msg"
              :class="message.fromMe ? 'bg-bubble-own text-own-fg' : 'border border-line bg-bubble-in text-in-fg'"
            >
              <svg viewBox="0 0 24 24" class="mr-1.5 inline-block size-3 align-[-2px] opacity-70" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg><button
                v-if="message.viewOnce && !message.fromMe && !message.read"
                type="button"
                class="min-h-11 text-left"
                data-testid="viewonce-locked"
                @click="privSession && privateRemote?.openViewOnce(privSession.sessionId, message.id)"
              >view once · tap to open</button>
              <template v-else>
                {{ message.text }}<span v-if="message.viewOnce" class="ml-2 text-micro">view once</span>
                <button
                  v-if="message.viewOnce && !message.fromMe"
                  type="button"
                  class="ml-2 min-h-11 px-2 text-micro text-muted underline"
                  data-testid="viewonce-close"
                  @click="privSession && privateRemote?.purgeRead(privSession.sessionId)"
                >close</button>
              </template>
            </div>
          </div>
        </div>
      </template>
      <div
        v-if="!win.loading && !win.messages.length && !win.loadError && !privSession"
        class="py-8 text-center text-meta text-muted"
      >
        no messages yet
      </div>
    </div>

    <div v-if="actionError" class="px-6 pb-1 text-meta text-danger" data-testid="action-error">
      {{ actionError }}
    </div>
    <component
      :is="PrivateChatSurface"
      v-if="PrivateChatSurface && privateLayer && peer"
      :key="peer.id"
      :peer-id="peer.id"
      :peer-name="peer.displayName"
      :blocked="notContacts"
      @verify="(privateLayer = false), (verificationOpen = true)"
      @leave="privateLayer = false"
    />
    <component
      :is="PrivateStarter"
      v-if="PrivateStarter && startOpen && peer"
      :key="`start-${peer.id}`"
      :peer-id="peer.id"
      :peer-name="peer.displayName"
      @started="enterLayer"
      @close="startOpen = false"
    />
    <ConfirmDialog
      v-if="lockHint"
      title="Private mode is locked"
      :body="`Private mode opens after you verify ${peer?.displayName ?? 'this contact'}'s device. You both compare six objects and digits; it takes a minute.`"
      confirm-label="Verify device"
      @confirm="openVerification"
      @cancel="lockHint = false"
    />
    <ConfirmDialog
      v-if="confirmEnd"
      title="End this private session?"
      body="Delete this private session and its messages for both people?"
      confirm-label="End session"
      @confirm="endSession"
      @cancel="confirmEnd = false"
    />
    <Composer
      v-show="!verificationOpen && !privateLayer"
      :offline="offline || notContacts || privateLayer || verificationOpen"
      :locked-reason="notContacts ? 'not contacts' : undefined"
      :reply-to="replyTo"
      :editing="editing"
      :staged="staged"
      :reply-target-name="replyTo ? senderName(replyTo) || title : ''"
      @send="onSend"
      @cancel="cancelStrip"
      @stage="stageFile"
    />
    </div>

    <MessageMenu
      v-if="menu"
      :message="menu.m"
      :own="canEdit(menu.m, session.user?.id)"
      :can-pin="canPinMsg"
      :can-delete="canDeleteMsg(menu.m)"
      :x="menu.x"
      :y="menu.y"
      @reply="replyTo = menu!.m"
      @copy="copyText(menu!.m)"
      @edit="editing = menu!.m"
      @pin="chatAction('pin', () => chats.setMessagePinned(menu!.m.id, !menu!.m.pinned))"
      @delete="chatAction('delete', () => chats.remove(menu!.m.id))"
      @close="menu = null"
    />
  </main>
</template>
