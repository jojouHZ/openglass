// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createApp, watch } from "vue";

import {
  bindApiClient,
  createApiClient,
  PRIVATE_REMOTE_KEY,
  useChatsStore,
  useContactsStore,
  useSessionStore,
} from "@openglass/core";

import App from "./App.vue";
import { pinia } from "./pinia";
import { initInstallPrompt } from "./pwa/install";
import { useThemeStore } from "./stores/theme";
import { ApiClientKey } from "./provide";
import { createAppRouter } from "./router";
import "@fontsource-variable/inter";
import "@fontsource/source-code-pro/400.css";
import "./styles/tokens.css";

async function bootstrap() {
  const api = await createApiClient({
    mode: import.meta.env.VITE_API_MODE ?? "mock",
    baseUrl: "/api/v1",
    wsUrl: "/api/v1/ws",
    privateModule: import.meta.env.VITE_PRIVATE_MODULE === "1",
  });
  bindApiClient(api);
  initInstallPrompt();

  const app = createApp(App);
  app.use(pinia);
  const theme = useThemeStore(pinia);
  theme.init();

  // Restored session → reopen realtime (fresh sessions connect on S4 mount)
  const session = useSessionStore(pinia);
  session.hydrate();
  // the colour mode belongs to whoever is signed in on this device
  watch(() => session.user?.id ?? null, (id) => theme.bindUser(id), { immediate: true });
  if (session.authed) {
    void useChatsStore(pinia).connectRealtime().catch(() => undefined);
  }

  // Private layer — pwa-dev only (VITE_PRIVATE_MODULE=1). The dynamic
  // import is behind a statically-replaced flag so the mvp bundle drops
  // this branch entirely; zero-trace teardown on logout + pagehide.
  // Mock mode never connects — the relay needs a live backend and the
  // UI says so honestly instead of retrying a socket that can't exist.
  if (
    import.meta.env.VITE_PRIVATE_MODULE === "1" &&
    import.meta.env.VITE_API_MODE !== "mock"
  ) {
    const { createPrivateRemoteFor } = await import(
      "@openglass/core/private/remote"
    );
    const { wirePrivateContacts, wirePrivateLifecycle } = await import("./privateBoot");
    // the host sees only the facade — even bootstrap wiring goes through
    // the contract; the store instance never crosses the MFE boundary
    const remote = createPrivateRemoteFor(pinia);
    app.provide(PRIVATE_REMOTE_KEY, remote);
    // user id resolves lazily — the SPA may boot before login completes;
    // the core loads identity+pins once the getter yields a real id
    remote.boot(
      "/api/v1/relay",
      () => session.accessToken,
      () => session.user?.id ?? "",
      "/api/v1",
    );
    wirePrivateLifecycle(remote, session);
    wirePrivateContacts(remote, useContactsStore(pinia));
  }

  app.use(createAppRouter());
  app.provide(ApiClientKey, api);
  app.mount("#app");

  // App SW only in live production builds — mock mode is served by MSW's
  // own worker, and dev doesn't need the cache.
  if (
    import.meta.env.PROD &&
    import.meta.env.VITE_API_MODE !== "mock" &&
    "serviceWorker" in navigator
  ) {
    void navigator.serviceWorker.register("/sw.js");
  }
}

void bootstrap();
