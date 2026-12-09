// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getOrCreateIdentity,
  prepareDeviceStore,
  prepareIdentityStore,
  wipeIdentityStore,
} from "./keys";

// node test env has no indexedDB — the guards are the contract here;
// browser behavior is covered by the E.5 two-client E2E.
describe("keys — IndexedDB guards", () => {
  it("getOrCreateIdentity fails loudly without IndexedDB", async () => {
    expect(typeof indexedDB).toBe("undefined");
    await expect(getOrCreateIdentity()).rejects.toThrow(/IndexedDB/);
  });

  it("wipeIdentityStore is a no-op without IndexedDB (zero-trace safe)", async () => {
    await expect(wipeIdentityStore()).resolves.toBeUndefined();
  });
});

describe("keys — IndexedDB roundtrip (fake-indexeddb)", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });
  afterEach(() => {
    // @ts-expect-error restore the absent global for the guard tests
    delete globalThis.indexedDB;
  });

  it("persists a non-extractable pair and reuses it on next call", async () => {
    const a = await getOrCreateIdentity();
    const b = await getOrCreateIdentity();
    const aRaw = new Uint8Array(
      await crypto.subtle.exportKey("raw", a.publicKey),
    );
    const bRaw = new Uint8Array(
      await crypto.subtle.exportKey("raw", b.publicKey),
    );
    expect(aRaw).toEqual(bRaw); // same device identity, not a new key
    expect(a.privateKey.extractable).toBe(false);
    expect(b.privateKey.extractable).toBe(false);
  });

  it("wipeIdentityStore deletes the DB — next identity is a NEW key", async () => {
    const a = await getOrCreateIdentity();
    await wipeIdentityStore();
    const b = await getOrCreateIdentity();
    const aRaw = new Uint8Array(
      await crypto.subtle.exportKey("raw", a.publicKey),
    );
    const bRaw = new Uint8Array(
      await crypto.subtle.exportKey("raw", b.publicKey),
    );
    expect(aRaw).not.toEqual(bRaw); // zero-trace: wiped, regenerated
  });

  it("does not report success when another connection blocks identity deletion", async () => {
    await getOrCreateIdentity();
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("openglass-private", 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await expect(wipeIdentityStore(50)).rejects.toThrow(/blocked/);
    } finally {
      db.close();
    }
    await wipeIdentityStore();
  });

  it("waits out a connection that closes in a moment instead of failing (CI flake)", async () => {
    await getOrCreateIdentity();
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("openglass-private", 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    setTimeout(() => db.close(), 30);
    await expect(wipeIdentityStore(2000)).resolves.toBeUndefined();
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain("openglass-private");
  });

  it("our own idle connections never block the wipe", async () => {
    await getOrCreateIdentity();
    await prepareDeviceStore(); // opens and closes; the helpers leave nothing open
    await expect(wipeIdentityStore(200)).resolves.toBeUndefined();
  });

  it("prepareIdentityStore wipes a leftover DB (dirty shutdown)", async () => {
    // an existing DB at boot means the previous session never tore down
    const a = await getOrCreateIdentity();
    await prepareIdentityStore();
    const b = await getOrCreateIdentity();
    const aRaw = new Uint8Array(
      await crypto.subtle.exportKey("raw", a.publicKey),
    );
    const bRaw = new Uint8Array(
      await crypto.subtle.exportKey("raw", b.publicKey),
    );
    expect(aRaw).not.toEqual(bRaw); // dirty-boot sweep → fresh identity
  });

  it("prepareIdentityStore keeps identity stable within a session", async () => {
    // boot-time sweep on a clean device creates the empty store once —
    // it must not churn identity that a later call legitimately creates
    await prepareIdentityStore();
    const a = await getOrCreateIdentity();
    const b = await getOrCreateIdentity();
    const aRaw = new Uint8Array(
      await crypto.subtle.exportKey("raw", a.publicKey),
    );
    const bRaw = new Uint8Array(
      await crypto.subtle.exportKey("raw", b.publicKey),
    );
    expect(aRaw).toEqual(bRaw);
  });
});
