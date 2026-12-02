// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only
<script setup lang="ts">
import { Lock, VenetianMask } from "lucide-vue-next";

// The private switch in the chat header (pwa-dev only). Lock = private mode
// is not available yet (the contact's device is not verified); mask = it is.
// The look of the whole chat changes only once an invite or session exists.
defineProps<{ state: "locked" | "ready" | "active"; disabled?: boolean }>();
defineEmits<{ press: [] }>();
</script>

<template>
  <button
    type="button"
    class="grid size-11 place-items-center"
    :class="state === 'active' ? 'text-primary' : 'text-muted'"
    :aria-label="state === 'active' ? 'switch to public layer' : state === 'ready' ? 'switch to private layer' : 'verify device'"
    :aria-pressed="state === 'active'"
    :disabled="disabled"
    data-testid="private-toggle"
    @click="$emit('press')"
  >
    <Lock v-if="state === 'locked'" class="size-5" :stroke-width="1.75" aria-hidden="true" />
    <VenetianMask v-else class="size-5" :stroke-width="1.75" aria-hidden="true" />
  </button>
</template>
