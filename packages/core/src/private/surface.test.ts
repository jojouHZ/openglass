// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment node

// R3.5 guards for the host boundary: the facade exposes exactly the contract
// and every snapshot is a whitelist — nothing secret can cross by accident.

import "fake-indexeddb/auto";
import { createPinia, setActivePinia } from "pinia";
import { describe, expect, it } from "vitest";

import { createPrivateRemote, type PrivateSessionView } from "./remote";
import { usePrivateStore, type PrivateSession } from "./store";

const CONTRACT = [
  "accept", "boot", "burn", "cancelInvite", "confirmSas", "confirmVerification", "connect",
  "decline", "dismissEnded", "endPeer", "forgetDevice", "openViewOnce", "purgeRead",
  "rejectVerification", "send", "startInvite", "startVerification", "stop", "teardown",
  "watchActiveSessions", "watchInvites", "watchRelayState", "watchSession", "watchVerification",
];

describe("PrivateRemote surface", () => {
  it("exposes exactly the contract: no store, no crypto, no extra commands", () => {
    setActivePinia(createPinia());
    const remote = createPrivateRemote(usePrivateStore());
    expect(Object.keys(remote).sort()).toEqual([...CONTRACT].sort());
    for (const v of Object.values(remote)) expect(typeof v).toBe("function");
  });

  it("session snapshots are a whitelist: secrets set on the session never cross", () => {
    setActivePinia(createPinia());
    const store = usePrivateStore();
    const secret = "rt-SECRET-RESUME-TOKEN";
    store.sessions.set("s1", {
      id: "s1",
      peer: { id: "peer-1", displayName: "P", tag: "p#1" },
      status: "verified",
      strict: false,
      burnOnRead: false,
      ttlEndsAt: null,
      peerOfflineUntil: null,
      resumeToken: secret,
      ownKeys: { rawPub: "RAW-PUB-MARKER" },
      pendingPeerPub: "PENDING-PUB-MARKER",
      pendingPeerSig: "PENDING-SIG-MARKER",
      pendingPeerIdent: "PENDING-IDENT-MARKER",
      sessionKey: {} as CryptoKey,
      sas: { symbols: [1, 2, 3, 4, 5, 6], digits: "123456" },
      messages: [],
      lastSeq: 7,
    } as unknown as PrivateSession);

    let view: PrivateSessionView | null = null;
    createPrivateRemote(store).watchSession("peer-1", (v) => {
      view = v;
    })();
    expect(view).not.toBeNull();
    expect(Object.keys(view as unknown as object).sort()).toEqual([
      "canSend", "messages", "peerId", "peerOfflineUntil", "sas", "sessionId", "status", "ttlEndsAt",
    ]);
    const json = JSON.stringify(view);
    for (const marker of [secret, "RAW-PUB-MARKER", "PENDING-PUB-MARKER", "PENDING-SIG-MARKER", "PENDING-IDENT-MARKER"]) {
      expect(json).not.toContain(marker);
    }
  });

  // F-R3.22: notify() runs host callbacks in a bare loop, so one throwing
  // watcher aborts the store mutation that triggered it and starves the
  // watchers after it. Enable once notify isolates listener failures.
  it.skip("a throwing host watcher neither breaks the store nor starves other watchers (F-R3.22)", () => {
    setActivePinia(createPinia());
    const store = usePrivateStore();
    let reached = false;
    store.onChange(() => {
      throw new Error("host bug");
    });
    store.onChange(() => {
      reached = true;
    });
    expect(() => store.notify()).not.toThrow();
    expect(reached).toBe(true);
  });
});
