// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment node

// R3.2 guards over local device pins: scoping, deletion, state machine, wipe.

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";

import { wipeIdentityStore } from "./keys";
import { deletePin, getPin, listPins, savePin, verificationState, type DevicePin } from "./pins";

const pin = (peer: string, key = "K1"): DevicePin => ({
  peerUserId: peer,
  keyId: `id-${key}`,
  publicKey: key,
  verifiedAt: "2026-12-16T00:00:00Z",
});

describe("device pins", () => {
  beforeEach(async () => {
    await wipeIdentityStore();
  });

  it("are scoped per signed-in user, including ids that share a prefix", async () => {
    await savePin("u1", pin("peer-a"));
    await savePin("u10", pin("peer-b"));
    await savePin("u1", pin("peer-c"));
    expect((await listPins("u1")).map((p) => p.peerUserId).sort()).toEqual(["peer-a", "peer-c"]);
    expect((await listPins("u10")).map((p) => p.peerUserId)).toEqual(["peer-b"]);
    expect(await getPin("u10", "peer-a")).toBeUndefined();
  });

  it("delete removes exactly one pin", async () => {
    await savePin("u1", pin("a"));
    await savePin("u1", pin("b"));
    await deletePin("u1", "a");
    expect(await getPin("u1", "a")).toBeUndefined();
    expect(await getPin("u1", "b")).toBeDefined();
  });

  it("report unverified, verified and key-changed (a missing key counts as changed)", async () => {
    expect(await verificationState("u1", "p", "K1")).toBe("unverified");
    await savePin("u1", pin("p", "K1"));
    expect(await verificationState("u1", "p", "K1")).toBe("verified");
    expect(await verificationState("u1", "p", "K2")).toBe("key-changed");
    expect(await verificationState("u1", "p", "")).toBe("key-changed");
  });

  it("are erased by the identity wipe (logout and forget leave no pins)", async () => {
    await savePin("u1", pin("a"));
    await wipeIdentityStore();
    expect(await listPins("u1")).toEqual([]);
  });
});
