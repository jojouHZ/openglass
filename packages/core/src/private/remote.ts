// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * PrivateRemote — the typed host↔remote boundary for the private layer.
 *
 * The PWA host must never reach into `usePrivateStore`: session keys,
 * pending key material, resume tokens and raw relay envelopes stay
 * inside the core module. The host receives immutable UI snapshots —
 * already-decrypted display payloads only — and sends commands back
 * through this interface (see docs/architecture/mfe-private-event-bus.md).
 *
 * Snapshots are emitted imperatively: `store.notify()` ticks after every
 * mutation. Host↔remote updates deliberately do NOT depend on Vue deep
 * reactivity across the module boundary.
 */

import type { Pinia } from "pinia";

import { sasFingerprint, type SasFingerprint } from "./engine";
import type { ConnState, PeerUser } from "./relay";
import {
  usePrivateStore,
  type PrivateSession,
  type PrivateEndReason,
  type PrivateStatus,
} from "./store";

export type { PrivateEndReason, PrivateStatus } from "./store";
export type { ConnState, PeerUser } from "./relay";

export type PrivateStoreInstance = ReturnType<typeof usePrivateStore>;

/** UI-safe snapshot of one private message — no crypto material. */
export interface PrivateMessageView {
  id: string;
  fromMe: boolean;
  text: string;
  ts: number;
  viewOnce: boolean;
  read: boolean;
}

/** UI-safe snapshot of a private session — whitelist-mapped from the
 *  internal PrivateSession; `sessionKey`, `ownKeys`, `pendingPeerPub`,
 *  `resumeToken` and `lastSeq` never cross the boundary. */
export interface PrivateSessionView {
  sessionId: string;
  peerId: string;
  status: PrivateStatus;
  /** SAS fingerprint for out-of-band comparison — symbol indexes into the
   *  shell's object set plus a digit code; display data only. */
  sas: SasFingerprint | null;
  messages: readonly PrivateMessageView[];
  ttlEndsAt: string | null;
  peerOfflineUntil: string | null;
  /** A session key exists — the composer may send. The CryptoKey
   *  itself never crosses this boundary. */
  canSend: boolean;
}

export interface PrivateInviteView {
  sessionId: string;
  peerId: string;
  peerName: string;
  strict: boolean;
  burnOnRead: boolean;
  /** this device has the peer's device pinned — accepting is allowed;
   *  otherwise the host sends the user to the verification first */
  verified: boolean;
}

export interface PrivateInvitesView {
  /** invites addressed to us, still unanswered */
  incoming: readonly PrivateInviteView[];
  /** peerIds with our unanswered outgoing invite */
  outgoing: readonly string[];
  /** peers whose invite was auto-declined while we had a live
   *  session — volatile "they tried to invite you" notes */
  missed: readonly { peerId: string; peerName: string }[];
  /** peers who declined our outgoing invite — busy means they were
   *  inside a live session, so "can't join right now" is honest */
  declined: readonly { peerId: string; peerName: string; busy: boolean }[];
  /** why a session or invite with a peer ended without the user asking —
   *  so nothing ends silently; dismissed with `dismissEnded` */
  ended: readonly { peerId: string; peerName: string; reason: PrivateEndReason }[];
}

/** UI-safe view of one of the peer's published device keys — public
 *  directory data only; pins and key material stay inside the core. */
export interface VerificationDeviceView {
  keyId: string;
  publicKey: string;
  label: string | null;
}

/** UI-safe snapshot of a device-verification ritual for one peer. */
export interface VerificationView {
  peerId: string;
  /** unverified: no pin; pending: ritual open, awaiting OOB confirm;
   *  verified: confirmed pin matches the shown key; key-changed: the
   *  shown key differs from the existing pin — re-verification needed */
  state: "unverified" | "pending" | "verified" | "key-changed";
  /** SAS-style fingerprint over both identity public keys — display
   *  data only, for out-of-band comparison */
  fingerprint: SasFingerprint | null;
  devices: readonly VerificationDeviceView[];
}

/** Everything a host may ask of the private module. */
export interface PrivateRemote {
  // lifecycle — the host owns platform lifecycle (pagehide, app pause,
  // logout) and maps it to these commands; the core never touches
  // window/document itself, so every shell can drive the same contract.
  boot(
    relayUrl: string,
    getAccessToken: () => string | null,
    meUserId?: string | (() => string),
    /** REST base for the identity-key directory (e.g. "/api/v1"); the
     *  transport is built inside the core — the host never sees it */
    apiBaseUrl?: string,
  ): void;
  connect(): void;
  stop(): void;
  /** Forget device trust: wipe volatile state, disconnect and delete
   *  the IndexedDB identity store. Ordinary pagehide uses stop instead. */
  teardown(): Promise<void>;

  /** Subscribe to the session view for a peer — immediate snapshot plus
   *  every subsequent mutation. Returns an unsubscribe handle. */
  watchSession(
    peerId: string,
    cb: (view: PrivateSessionView | null) => void,
  ): () => void;
  watchInvites(cb: (view: PrivateInvitesView) => void): () => void;
  watchRelayState(cb: (state: ConnState) => void): () => void;

  // commands — the host may ask, never inspect
  startInvite(
    peer: PeerUser,
    opts?: { ttlSeconds?: number; burnOnRead?: boolean; strict?: boolean },
  ): void;
  cancelInvite(peerId: string): void;
  accept(sessionId: string): void;
  decline(sessionId: string): void;
  confirmSas(sessionId: string): void;
  burn(sessionId: string): void;
  send(
    sessionId: string,
    text: string,
    opts?: { viewOnce?: boolean },
  ): Promise<void>;
  /** The reader tapped to open a view-once message: receipt it so the
   *  sender's copy goes. Until then its text stays out of the view. */
  openViewOnce(sessionId: string, messageId: string): void;
  purgeRead(sessionId: string): void;
  /** The contact was removed: burn any session with the peer and forget
   *  the device pin. Private trust must not outlive the contact. */
  endPeer(peerId: string): void;
  dismissEnded(peerId: string): void;

  // device verification (F7) — the ritual lives in the ordinary chat
  // window; the host renders safe snapshots, the core owns pins
  /** Snapshot per peer: pin state, published device keys, ritual
   *  fingerprint. Emits immediately and on every mutation. */
  watchVerification(
    peerId: string,
    cb: (view: VerificationView) => void,
  ): () => void;
  /** Fetch the peer's published keys and open the ritual for `keyId`
   *  (defaults to the first key). Computes the OOB fingerprint. */
  startVerification(peerId: string, keyId?: string): Promise<void>;
  /** OOB comparison succeeded — persist the pin for the shown key. */
  confirmVerification(peerId: string): Promise<void>;
  /** OOB comparison failed or aborted — discard the pending ritual. */
  rejectVerification(peerId: string): void;
  /** All live private sessions as safe views. */
  watchActiveSessions(
    cb: (views: PrivateSessionView[]) => void,
  ): () => void;
  /** Forget this device: revoke the published key, wipe identity, pins
   *  and volatile state. Same destructive path as logout. */
  forgetDevice(): Promise<void>;
}

function toSessionView(
  s: PrivateSession | null | undefined,
): PrivateSessionView | null {
  if (!s) return null;
  return {
    sessionId: s.id,
    peerId: s.peer.id,
    status: s.status,
    sas: s.sas
      ? { symbols: [...s.sas.symbols], digits: s.sas.digits }
      : null,
    messages: s.messages.map((m) => ({
      id: m.id,
      fromMe: m.fromMe,
      // an unopened view-once message carries no text across the boundary
      text: m.viewOnce && !m.fromMe && !m.read ? "" : m.text,
      ts: m.ts,
      viewOnce: !!m.viewOnce,
      read: !!m.read,
    })),
    ttlEndsAt: s.ttlEndsAt,
    peerOfflineUntil: s.peerOfflineUntil,
    canSend: !!s.sessionKey,
  };
}

/** Wrap the private store in the host-facing contract. */
export function createPrivateRemote(
  store: PrivateStoreInstance,
): PrivateRemote {
  const sessionSubs = new Map<
    string,
    Set<(view: PrivateSessionView | null) => void>
  >();
  const inviteSubs = new Set<(view: PrivateInvitesView) => void>();
  const relaySubs = new Set<(state: ConnState) => void>();
  const verifSubs = new Map<
    string,
    Set<(view: VerificationView) => void>
  >();
  const activeSubs = new Set<(views: PrivateSessionView[]) => void>();
  /** per-peer open ritual — the device key being compared and its
   *  fingerprint; discarded by confirm/reject */
  const verifPending = new Map<string, { keyId: string; publicKey: string }>();
  const verifFingerprint = new Map<string, SasFingerprint>();
  const verifDevices = new Map<string, VerificationDeviceView[]>();
  const verifRequests = new Map<string, symbol>();
  /** per-peer answer of the last directory check — does the pinned key still
   *  exist in the peer's published keys? Throttled; unknown = not missing. */
  const dirCheck = new Map<string, { at: number; missing: boolean }>();
  const DIR_CHECK_TTL_MS = 30_000;
  let verificationGeneration = store.generation;

  /** A pin only means something while the pinned device is still published.
   *  Fail soft: an unreachable directory leaves the pin as it is. */
  async function checkDirectory(peerId: string): Promise<void> {
    await store.ready;
    const pin = store.pins.get(peerId);
    if (!pin || !store.directory) return;
    const seen = dirCheck.get(peerId);
    if (seen && Date.now() - seen.at < DIR_CHECK_TTL_MS) return;
    const generation = store.generation;
    dirCheck.set(peerId, { at: Date.now(), missing: seen?.missing ?? false });
    try {
      const keys = await store.listPeerKeys(peerId);
      if (generation !== store.generation) return;
      const missing = !keys.some((k) => k.keyId === pin.keyId && k.publicKey === pin.publicKey);
      dirCheck.set(peerId, { at: Date.now(), missing });
      emit();
    } catch {
      /* directory unreachable — no false alarm */
    }
  }

  function invitesView(): PrivateInvitesView {
    return {
      incoming: store.incomingInvites.map((s) => ({
        sessionId: s.id,
        peerId: s.peer.id,
        peerName: s.peer.displayName ?? s.peer.tag ?? s.peer.id,
        strict: s.strict,
        burnOnRead: s.burnOnRead,
        verified: store.pins.has(s.peer.id),
      })),
      outgoing: [...store.outgoingInvites],
      missed: [...store.missedInvites.entries()].map(([peerId, v]) => ({
        peerId,
        peerName: v.peerName,
      })),
      declined: [...store.declinedOutgoing.entries()].map(([peerId, v]) => ({
        peerId,
        peerName: v.peerName,
        busy: v.busy,
      })),
      ended: [...store.ended.entries()].map(([peerId, v]) => ({
        peerId,
        peerName: v.peerName,
        reason: v.reason,
      })),
    };
  }

  function verificationView(peerId: string): VerificationView {
    const pin = store.pins.get(peerId);
    const pending = verifPending.get(peerId);
    let state: VerificationView["state"] = "unverified";
    if (pending) {
      state = !pin
        ? "pending"
        : pin.publicKey === pending.publicKey
          ? "verified"
          : "key-changed";
    } else if (pin) {
      state = dirCheck.get(peerId)?.missing ? "key-changed" : "verified";
    }
    return {
      peerId,
      state,
      fingerprint: verifFingerprint.get(peerId) ?? null,
      devices: verifDevices.get(peerId) ?? [],
    };
  }

  function emit(): void {
    if (verificationGeneration !== store.generation) {
      verificationGeneration = store.generation;
      verifPending.clear();
      verifFingerprint.clear();
      verifDevices.clear();
      verifRequests.clear();
      dirCheck.clear();
    }
    for (const [peerId, subs] of sessionSubs) {
      const view = toSessionView(store.sessionByPeer(peerId));
      for (const cb of subs) cb(view);
    }
    const invites = invitesView();
    for (const cb of inviteSubs) cb(invites);
    for (const cb of relaySubs) cb(store.relayState);
    for (const [peerId, subs] of verifSubs) {
      const view = verificationView(peerId);
      for (const cb of subs) cb(view);
    }
    const active = store.activeSessions.map((s) => toSessionView(s)!);
    for (const cb of activeSubs) cb(active);
  }

  store.onChange(emit);

  return {
    boot(relayUrl, getAccessToken, meUserId, apiBaseUrl) {
      store.boot(
        relayUrl,
        getAccessToken,
        undefined,
        meUserId,
        apiBaseUrl ?? undefined,
      );
    },
    connect() {
      store.connect();
    },
    stop() {
      store.stop();
    },
    teardown() {
      return store.teardown();
    },
    watchSession(peerId, cb) {
      let subs = sessionSubs.get(peerId);
      if (!subs) {
        subs = new Set();
        sessionSubs.set(peerId, subs);
      }
      subs.add(cb);
      cb(toSessionView(store.sessionByPeer(peerId)));
      return () => {
        subs.delete(cb);
        if (!subs.size) sessionSubs.delete(peerId);
      };
    },
    watchInvites(cb) {
      inviteSubs.add(cb);
      cb(invitesView());
      return () => inviteSubs.delete(cb);
    },
    watchRelayState(cb) {
      relaySubs.add(cb);
      cb(store.relayState);
      return () => relaySubs.delete(cb);
    },

    startInvite(peer, opts) {
      store.startInvite(peer, opts);
    },
    cancelInvite(peerId) {
      store.cancelInvite(peerId);
    },
    accept(sessionId) {
      store.accept(sessionId);
    },
    decline(sessionId) {
      store.decline(sessionId);
    },
    confirmSas(sessionId) {
      store.markVerified(sessionId);
    },
    burn(sessionId) {
      store.burn(sessionId);
    },
    send(sessionId, text, opts) {
      return store.send(sessionId, text, opts);
    },
    openViewOnce(sessionId, messageId) {
      store.openViewOnce(sessionId, messageId);
    },
    endPeer(peerId) {
      store.endPeer(peerId);
    },
    dismissEnded(peerId) {
      store.dismissEnded(peerId);
    },
    purgeRead(sessionId) {
      store.purgeRead(sessionId);
    },

    watchVerification(peerId, cb) {
      let subs = verifSubs.get(peerId);
      if (!subs) {
        subs = new Set();
        verifSubs.set(peerId, subs);
      }
      subs.add(cb);
      cb(verificationView(peerId));
      void checkDirectory(peerId);
      return () => {
        subs.delete(cb);
        if (!subs.size) verifSubs.delete(peerId);
      };
    },
    async startVerification(peerId, keyId) {
      emit();
      const generation = store.generation;
      const request = Symbol();
      verifRequests.set(peerId, request);
      verifPending.delete(peerId);
      verifFingerprint.delete(peerId);
      verifDevices.delete(peerId);
      emit();
      const current = () => generation === store.generation && verifRequests.get(peerId) === request;
      await store.ready;
      if (!current() || !store.identity || !store.meUserId) return;
      const identity = store.identity;
      const keys = await store.listPeerKeys(peerId);
      if (!current()) return;
      // no device picker: the newest published device (the server lists oldest first)
      const key = keyId ? keys.find((k) => k.keyId === keyId) : keys[keys.length - 1];
      const fingerprint = key ? await sasFingerprint(identity.pubB64, key.publicKey) : null;
      if (!current()) return;
      verifDevices.set(peerId, keys.map((k) => ({
        keyId: k.keyId,
        publicKey: k.publicKey,
        label: k.label ?? null,
      })));
      if (key && fingerprint) {
        verifPending.set(peerId, { keyId: key.keyId, publicKey: key.publicKey });
        verifFingerprint.set(peerId, fingerprint);
      }
      emit();
    },
    async confirmVerification(peerId) {
      emit();
      const generation = store.generation;
      const pending = verifPending.get(peerId);
      if (!pending) return;
      await store.ready;
      if (generation !== store.generation || verifPending.get(peerId) !== pending) return;
      await store.addPin({
        peerUserId: peerId,
        keyId: pending.keyId,
        publicKey: pending.publicKey,
        verifiedAt: new Date().toISOString(),
      });
      if (generation !== store.generation || verifPending.get(peerId) !== pending) return;
      verifPending.delete(peerId);
      dirCheck.delete(peerId);
      emit();
    },
    rejectVerification(peerId) {
      verifRequests.delete(peerId);
      verifPending.delete(peerId);
      verifFingerprint.delete(peerId);
      emit();
    },
    watchActiveSessions(cb) {
      activeSubs.add(cb);
      cb(store.activeSessions.map((s) => toSessionView(s)!));
      return () => activeSubs.delete(cb);
    },
    forgetDevice() {
      return store.teardown();
    },
  };
}

/** Composition-root helper — the host builds the remote through this
 *  factory and never holds the store instance at all. */
export function createPrivateRemoteFor(pinia: Pinia): PrivateRemote {
  return createPrivateRemote(usePrivateStore(pinia));
}
