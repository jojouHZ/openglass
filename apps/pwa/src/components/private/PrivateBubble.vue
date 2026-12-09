// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only
<script setup lang="ts">
import { Flame, VenetianMask } from "lucide-vue-next";
import type { PrivateMessageView } from "@openglass/core/private/remote";
import { usePrivateRemote } from "../../privateRemote";

// One private message (pwa-dev only). Its own shape and a mask glyph keep it
// apart from public bubbles; a closed view-once message is a red-flame
// placeholder until the reader taps it.
defineProps<{ message: PrivateMessageView; sessionId: string }>();
const remote = usePrivateRemote();
</script>

<template>
  <div class="mb-2 flex" :class="message.fromMe ? 'justify-end' : 'justify-start'">
    <div
      class="pv-bubble min-w-0 max-w-[85%] whitespace-pre-wrap break-words [overflow-wrap:anywhere] px-3 py-2 text-msg"
      :class="message.fromMe ? 'bg-bubble-own text-own-fg' : 'bg-bubble-in text-in-fg'"
      data-testid="priv-bubble"
    >
      <VenetianMask class="mr-1.5 inline-block size-3.5 align-[-3px] opacity-80" :stroke-width="2" aria-hidden="true" />
      <button
        v-if="message.viewOnce && !message.fromMe && !message.read"
        type="button"
        class="min-h-11 text-left"
        data-testid="viewonce-locked"
        @click="remote.openViewOnce(sessionId, message.id)"
      >
        <Flame class="mr-1 inline-block size-4 align-[-3px] text-danger" :stroke-width="2.25" aria-hidden="true" />view once · tap to open
      </button>
      <template v-else>
        {{ message.text }}<span v-if="message.viewOnce" class="ml-2 inline-flex items-center gap-0.5 text-micro"><Flame class="size-3 text-danger" :stroke-width="2.25" aria-hidden="true" />view once</span>
        <button
          v-if="message.viewOnce && !message.fromMe"
          type="button"
          class="ml-2 min-h-11 px-2 text-micro text-muted underline"
          data-testid="viewonce-close"
          @click="remote.purgeRead(sessionId)"
        >close</button>
      </template>
    </div>
  </div>
</template>
