// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment node

// R3.1 guards over the cryptographic primitives of the private layer.

import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";

import {
  decryptEnvelope,
  deriveSessionKey,
  encryptEnvelope,
  fromB64,
  generateSessionKeyPair,
  sasFingerprint,
  toB64,
} from "./engine";
import { getOrCreateDeviceIdentity, signWithIdentity, verifyIdentitySignature } from "./identity";
import { wipeIdentityStore } from "./keys";

async function pairOfKeys() {
  const a = await generateSessionKeyPair();
  const b = await generateSessionKeyPair();
  return { a, b, kA: await deriveSessionKey(a, b.rawPub), kB: await deriveSessionKey(b, a.rawPub) };
}

describe("AES-GCM envelopes", () => {
  it("round-trips between the two ends and never reuses an IV", async () => {
    const { kA, kB } = await pairOfKeys();
    const ivs = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const env = await encryptEnvelope(kA, { k: "t", id: `m${i}`, text: `hello ${i}` });
      ivs.add(env.iv);
      if (i % 50 === 0) {
        expect(await decryptEnvelope(kB, env)).toMatchObject({ text: `hello ${i}` });
      }
    }
    expect(ivs.size).toBe(300);
  });

  it("rejects a flipped ciphertext byte, a swapped IV and the wrong key", async () => {
    const { kA, kB } = await pairOfKeys();
    const other = await pairOfKeys();
    const env = await encryptEnvelope(kA, { k: "t", id: "1", text: "secret" });
    const ct = fromB64(env.ct);
    ct[0] ^= 1;
    await expect(decryptEnvelope(kB, { ...env, ct: toB64(ct) })).rejects.toThrow();
    const iv = fromB64(env.iv);
    iv[0] ^= 1;
    await expect(decryptEnvelope(kB, { ...env, iv: toB64(iv) })).rejects.toThrow();
    await expect(decryptEnvelope(other.kB, env)).rejects.toThrow();
  });

  it("keeps every key non-extractable", async () => {
    const { a, kA } = await pairOfKeys();
    expect(kA.extractable).toBe(false);
    expect(a.privateKey.extractable).toBe(false);
    await wipeIdentityStore();
    const id = await getOrCreateDeviceIdentity("guard-user");
    expect(id.pair.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("pkcs8", id.pair.privateKey)).rejects.toThrow();
  });

  // F-R3.1: the two ends share one key and the ciphertext has no direction,
  // session or counter binding (no AAD), so a relay can reflect a message
  // back to its sender, replay or reorder it. Enable once envelopes are bound.
  it.skip("does not accept a message reflected back to its own sender (F-R3.1)", async () => {
    const { kA } = await pairOfKeys();
    const env = await encryptEnvelope(kA, { k: "t", id: "1", text: "mine" });
    await expect(decryptEnvelope(kA, env)).rejects.toThrow();
  });
});

describe("identity signatures and SAS", () => {
  it("a signature binds the exact bytes and the signer", async () => {
    await wipeIdentityStore();
    const a = await getOrCreateDeviceIdentity("sig-a");
    const b = await getOrCreateDeviceIdentity("sig-b");
    const data = new TextEncoder().encode("ephemeral-pub-1");
    const sig = await signWithIdentity(a, data);
    expect(await verifyIdentitySignature(a.pubB64, data, sig)).toBe(true);
    expect(await verifyIdentitySignature(a.pubB64, new TextEncoder().encode("ephemeral-pub-2"), sig)).toBe(false);
    expect(await verifyIdentitySignature(b.pubB64, data, sig)).toBe(false);
    expect(await verifyIdentitySignature(a.pubB64, data, "AAAA")).toBe(false);
    expect(await verifyIdentitySignature("not-a-key", data, sig)).toBe(false);
  });

  it("the SAS is symmetric and spreads over its whole alphabet", async () => {
    const a = await generateSessionKeyPair();
    const b = await generateSessionKeyPair();
    expect(await sasFingerprint(a.rawPub, b.rawPub)).toEqual(await sasFingerprint(b.rawPub, a.rawPub));
    const seen = new Set<number>();
    for (let i = 0; i < 150; i++) {
      const x = await generateSessionKeyPair();
      (await sasFingerprint(a.rawPub, x.rawPub)).symbols.forEach((s) => seen.add(s));
    }
    expect(seen.size).toBeGreaterThan(100); // 900 draws over 128 symbols
  });

  // F-R3.2: check-then-create is not atomic, so two concurrent callers can
  // end up holding different keys while only one is persisted.
  it.skip("concurrent first use yields one identity (F-R3.2)", async () => {
    await wipeIdentityStore();
    const [x, y] = await Promise.all([
      getOrCreateDeviceIdentity("race-user"),
      getOrCreateDeviceIdentity("race-user"),
    ]);
    expect(x.pubB64).toBe(y.pubB64);
  });
});
