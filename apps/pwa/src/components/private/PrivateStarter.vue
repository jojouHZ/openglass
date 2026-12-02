// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only
<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import type { ConnState } from "@openglass/core/private/remote";
import { usePrivateRemote } from "../../privateRemote";
import ConfirmDialog from "../ConfirmDialog.vue";
import PrivateSheet from "./PrivateSheet.vue";
import { useSessionGuard } from "./useSessionGuard";

// One action starts private mode: the switch opens this sheet, its button
// sends the invite. Closing the sheet changes nothing. If another private
// session is live the user is asked first (one private session per client).
const props = defineProps<{ peerId: string; peerName: string }>();
const emit = defineEmits<{ started: []; close: [] }>();
const remote = usePrivateRemote();
const open = ref(true);
const relay = ref<ConnState>("offline");
let started = false;
const off = remote.watchRelayState((value) => { relay.value = value; });
onBeforeUnmount(off);
const { pendingSwitch, otherLiveName, requestOrConfirm, confirmSwitch } = useSessionGuard(() => props.peerId);

function start(opts: { ttlSeconds: number; strict: boolean }) {
  requestOrConfirm(() => {
    remote.startInvite({ id: props.peerId, displayName: props.peerName }, opts);
    started = true;
    emit("started");
  });
}
function cancelSwitch() {
  pendingSwitch.value = null;
  emit("close");
}
watch(open, (isOpen) => {
  if (!isOpen && !started && !pendingSwitch.value) emit("close");
});
</script>

<template>
  <PrivateSheet v-model:open="open" :can-start="relay === 'online'" @start="start" />
  <ConfirmDialog
    v-if="pendingSwitch"
    title="End the current private session?"
    :body="`You have an active private session with ${otherLiveName}. Starting a new one will end it.`"
    confirm-label="End & start"
    @confirm="confirmSwitch"
    @cancel="cancelSwitch"
  />
</template>
