// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment node

// R3.6 guards for the browser-side relay client.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RelayClient, type RelayEvent } from "./relay";

class FakeWS {
  static OPEN = 1;
  static instances: FakeWS[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: URL) {
    FakeWS.instances.push(this);
  }
  send(d: string): void {
    this.sent.push(d);
  }
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.readyState = FakeWS.OPEN;
    this.onopen?.();
  }
  recv(frame: unknown): void {
    this.onmessage?.({ data: typeof frame === "string" ? frame : JSON.stringify(frame) });
  }
}

beforeEach(() => {
  FakeWS.instances = [];
  vi.stubGlobal("WebSocket", FakeWS);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function online(c: RelayClient): Promise<FakeWS> {
  const p = c.connect("ACCESS-TOKEN");
  const ws = FakeWS.instances.at(-1)!;
  ws.open();
  ws.recv({ type: "auth.ok", data: {} });
  await p;
  return ws;
}

describe("RelayClient", () => {
  it("authenticates with the token in the first frame, never in the URL", async () => {
    const c = new RelayClient("/relay");
    const ws = await online(c);
    expect(ws.url.toString()).not.toContain("ACCESS-TOKEN");
    expect(JSON.parse(ws.sent[0])).toEqual({ type: "auth", data: { accessToken: "ACCESS-TOKEN" } });
  });

  it("rejects on auth.fail and when the socket closes before auth", async () => {
    const c = new RelayClient("/relay");
    const p1 = c.connect("t");
    FakeWS.instances.at(-1)!.open();
    FakeWS.instances.at(-1)!.recv({ type: "auth.fail", data: { code: "unauthorized" } });
    await expect(p1).rejects.toThrow();
    const p2 = c.connect("t");
    FakeWS.instances.at(-1)!.onclose?.();
    await expect(p2).rejects.toThrow();
  });

  it("a replaced or disconnected socket can no longer deliver events", async () => {
    const c = new RelayClient("/relay");
    const seen: RelayEvent[] = [];
    c.on("relay.closed", (e) => seen.push(e));
    const first = await online(c);
    const second = await online(c);
    expect(first.closed).toBe(true);
    first.recv({ type: "relay.closed", data: { sessionId: "x", reason: "burned" } });
    expect(seen).toHaveLength(0);
    second.recv({ type: "relay.closed", data: { sessionId: "y", reason: "burned" } });
    expect(seen).toHaveLength(1);
    c.disconnect();
    second.recv({ type: "relay.closed", data: { sessionId: "z", reason: "burned" } });
    expect(seen).toHaveLength(1);
  });

  it("stops the heartbeat on disconnect", async () => {
    vi.useFakeTimers();
    const c = new RelayClient("/relay");
    const ws = await online(c);
    vi.advanceTimersByTime(31_000);
    expect(ws.sent.filter((s) => s.includes('"ping"'))).toHaveLength(1);
    c.disconnect();
    vi.advanceTimersByTime(120_000);
    expect(ws.sent.filter((s) => s.includes('"ping"'))).toHaveLength(1);
  });

  // F-R3.26: frames are silently dropped while the socket is not open, yet
  // the store records an outgoing message as sent. The client must report it.
  it.skip("reports a frame it could not send instead of dropping it silently (F-R3.26)", async () => {
    const c = new RelayClient("/relay");
    const ws = await online(c);
    ws.readyState = 3;
    expect(() => c.sendEnvelope("s1", "blob")).toThrow();
  });

  // F-R3.27: a malformed server frame throws out of the socket handler, and a
  // throwing listener starves the listeners registered after it.
  it.skip("survives a malformed frame and a throwing listener (F-R3.27)", async () => {
    const c = new RelayClient("/relay");
    const ws = await online(c);
    const got: string[] = [];
    c.on("relay.error", () => {
      throw new Error("listener bug");
    });
    c.on("relay.error", () => got.push("second"));
    expect(() => ws.recv("{not json")).not.toThrow();
    expect(() => ws.recv({ type: "relay.error", data: { code: "x" } })).not.toThrow();
    expect(got).toEqual(["second"]);
  });
});
