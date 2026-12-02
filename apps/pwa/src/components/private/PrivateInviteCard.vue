// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

<!-- Private invite card — rendered inside S5 for a DM peer.
     pwa-dev only (the route graph and this import sit behind
     VITE_PRIVATE_MODULE; the mvp bundle never sees this file). -->

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";

import type { PrivateInvitesView } from "@openglass/core/private/remote";

import { usePrivateRemote, usePrivateSession } from "../../privateRemote";
import ConfirmDialog from "../ConfirmDialog.vue";
import { useSessionGuard } from "./useSessionGuard";

const props = defineProps<{ peerId: string; chatId: string }>();
const emit = defineEmits<{ verify: [sessionId: string]; verifyDevice: []; open: [] }>();
const remote = usePrivateRemote();
// rule 5 — one private session per client: accepting while another
// is live asks, then terminates the previous one
const { pendingSwitch, otherLiveName, requestOrConfirm, confirmSwitch } = useSessionGuard(() => props.peerId);

const session = usePrivateSession(() => props.peerId);
const invites = ref<PrivateInvitesView>({ incoming: [], outgoing: [], missed: [], declined: [], ended: [] });
const stopInvites = remote.watchInvites((v) => (invites.value = v));
onBeforeUnmount(stopInvites);

/** incoming invite from this peer, or our outgoing pending invite */
const incoming = computed(() =>
  invites.value.incoming.find((i) => i.peerId === props.peerId) ?? null,
);
const outgoing = computed(() => invites.value.outgoing.includes(props.peerId));
/** they tried to invite us while we were busy — invite auto-declined */
const missed = computed(() => invites.value.missed.find((m) => m.peerId === props.peerId) ?? null);
/** our invite to this peer was declined — busy means a live session, not a refusal */
const declined = computed(() => invites.value.declined.find((d) => d.peerId === props.peerId) ?? null);
/** why a session/invite with this peer ended without the user asking */
const ended = computed(() => invites.value.ended.find((e) => e.peerId === props.peerId) ?? null);
const endedText = computed(() => {
  const e = ended.value;
  if (!e) return "";
  switch (e.reason) {
    case "key-changed":
      return `${e.peerName}'s device key doesn't match your saved check, so no private session started. Verify the device again.`;
    case "contact-removed":
      return `The private session ended because ${e.peerName} is no longer a contact.`;
    default:
      return `Couldn't start a private session with ${e.peerName} — verify their device first.`;
  }
});
/** a live session — past the invite phase (key exchange or later) */
const live = computed(() => {
  const s = session.value;
  return s && s.status !== "incoming" && s.status !== "inviting" ? s : null;
});

function doAccept() {
  if (!incoming.value) return;
  remote.accept(incoming.value.sessionId);
  emit("verify", incoming.value.sessionId);
}
function accept() {
  if (!incoming.value) return;
  requestOrConfirm(doAccept);
}
function decline() {
  if (incoming.value) remote.decline(incoming.value.sessionId);
}
</script>

<template>
  <!-- live session → a slim banner that jumps into S12 -->
  <button
    v-if="live && !incoming"
    class="mx-6 mt-2 flex w-[calc(100%-3rem)] items-center gap-2 rounded-card border border-line bg-soft px-4 py-2 text-left"
    data-testid="private-live-banner"
    @click="emit('open')"
  >
    <svg viewBox="0 0 24 24" class="size-4 shrink-0 text-accent" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
    <span class="min-w-0 flex-1 truncate text-meta text-ink">
      private session {{ live.status === "verified" ? "· verified" : "· unverified" }}
    </span>
  </button>

  <!-- incoming invite → accept / decline card -->
  <div
    v-else-if="incoming"
    class="mx-6 mt-2 flex items-center gap-3 rounded-card border border-accent/40 bg-soft px-4 py-3"
    data-testid="private-invite-card"
  >
    <svg viewBox="0 0 24 24" class="size-5 shrink-0 text-accent" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
    <div class="min-w-0 flex-1">
      <div class="text-msg text-ink">private session invite</div>
      <div class="text-meta text-muted">
        ephemeral · e2e after fingerprint verify · leaves no trace
      </div>
    </div>
    <button
      v-if="incoming.verified"
      class="rounded-pill bg-primary px-4 py-1.5 text-meta text-primary-foreground"
      data-testid="private-accept"
      @click="accept()"
    >
      accept
    </button>
    <button
      v-else
      class="rounded-pill bg-primary px-4 py-1.5 text-meta text-primary-foreground"
      data-testid="private-invite-verify"
      @click="emit('verifyDevice')"
    >
      verify device
    </button>
    <button
      class="rounded-pill px-4 py-1.5 text-meta text-muted"
      data-testid="private-decline"
      @click="decline"
    >
      decline
    </button>
  </div>

  <!-- our outgoing invite — waiting state -->
  <div
    v-else-if="outgoing"
    class="mx-6 mt-2 flex items-center gap-2 rounded-card border border-line bg-soft px-4 py-2"
    data-testid="private-outgoing"
  >
    <svg viewBox="0 0 24 24" class="size-4 shrink-0 animate-pulse text-muted" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
    <span class="text-meta text-muted">private invite sent — waiting…</span>
  </div>

  <!-- a session or invite ended on its own: always say why and what next -->
  <div
    v-else-if="ended"
    class="mx-6 mt-2 flex items-center gap-2 rounded-card border border-line bg-soft px-4 py-2"
    role="status"
    data-testid="private-ended-note"
  >
    <span class="min-w-0 flex-1 text-meta text-ink">{{ endedText }}</span>
    <button
      v-if="ended.reason !== 'contact-removed'"
      class="min-h-11 shrink-0 rounded-pill border border-line px-3 text-meta text-ink"
      data-testid="private-ended-verify"
      @click="emit('verifyDevice')"
    >
      verify device
    </button>
    <button
      class="min-h-11 shrink-0 px-2 text-meta text-muted"
      aria-label="dismiss"
      data-testid="private-ended-dismiss"
      @click="remote.dismissEnded(peerId)"
    >
      ✕
    </button>
  </div>

  <!-- our invite was declined — busy is honest "can't join right now" -->
  <div
    v-else-if="declined"
    class="mx-6 mt-2 flex items-center gap-2 rounded-card border border-line bg-soft px-4 py-2"
    data-testid="private-declined"
  >
    <svg viewBox="0 0 24 24" class="size-4 shrink-0 text-muted" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
    <span class="text-meta text-muted">
      {{ declined.busy ? "can't join a private session right now — they're in one" : "couldn't start a private session — try again later" }}
    </span>
  </div>

  <!-- they tried to invite us while a session was live -->
  <div
    v-else-if="missed"
    class="mx-6 mt-2 flex items-center gap-2 rounded-card border border-line bg-soft px-4 py-2"
    data-testid="private-missed"
  >
    <svg viewBox="0 0 24 24" class="size-4 shrink-0 text-muted" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
    <span class="text-meta text-muted">tried to invite you while you were in a private session</span>
  </div>

  <ConfirmDialog
    v-if="pendingSwitch"
    title="End the current private session?"
    :body="`You have an active private session with ${otherLiveName}. Accepting a new one will end it.`"
    confirm-label="End & accept"
    @confirm="confirmSwitch"
    @cancel="pendingSwitch = null"
  />
</template>
