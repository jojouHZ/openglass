// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment node

// R4.5 guards for the public realtime client.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WsClient } from "./ws";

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

async function online(c: WsClient, token = "ACCESS-TOKEN"): Promise<FakeWS> {
  const p = c.connect(token);
  const ws = FakeWS.instances.at(-1)!;
  ws.open();
  ws.recv({ type: "auth.ok", seq: 1, data: {} });
  await p;
  return ws;
}

describe("WsClient", () => {
  it("authenticates in the first frame, never in the URL", async () => {
    const ws = await online(new WsClient("/api/v1/ws"));
    expect(ws.url.toString()).not.toContain("ACCESS-TOKEN");
    expect(JSON.parse(ws.sent[0]!)).toEqual({ type: "auth", data: { accessToken: "ACCESS-TOKEN" } });
  });

  it("reconnects with the highest sequence number it has seen", async () => {
    const c = new WsClient("/api/v1/ws");
    const ws = await online(c);
    ws.recv({ type: "message.new", seq: 7, data: {} });
    ws.recv({ type: "message.new", seq: 5, data: {} }); // out of order never lowers it
    const p = c.connect("t2");
    const next = FakeWS.instances.at(-1)!;
    expect(next.url.searchParams.get("last_seq")).toBe("7");
    next.open();
    next.recv({ type: "auth.ok", seq: 8, data: {} });
    await p;
  });

  it("rejects on auth.fail and when the socket closes before auth", async () => {
    const c = new WsClient("/api/v1/ws");
    const p1 = c.connect("t");
    FakeWS.instances.at(-1)!.open();
    FakeWS.instances.at(-1)!.recv({ type: "auth.fail", data: {} });
    await expect(p1).rejects.toThrow();
    const p2 = c.connect("t");
    FakeWS.instances.at(-1)!.onclose?.();
    await expect(p2).rejects.toThrow();
  });

  it("a replaced or disconnected socket can no longer deliver events", async () => {
    const c = new WsClient("/api/v1/ws");
    const seen: unknown[] = [];
    c.on("message.new", (e) => seen.push(e));
    const first = await online(c);
    const second = await online(c);
    expect(first.closed).toBe(true);
    first.recv({ type: "message.new", seq: 3, data: {} });
    expect(seen).toHaveLength(0);
    second.recv({ type: "message.new", seq: 4, data: {} });
    expect(seen).toHaveLength(1);
    c.disconnect();
    second.recv({ type: "message.new", seq: 5, data: {} });
    expect(seen).toHaveLength(1);
  });

  it("pings every 30 s while online and stops after disconnect", async () => {
    vi.useFakeTimers();
    const c = new WsClient("/api/v1/ws");
    const ws = await online(c);
    vi.advanceTimersByTime(31_000);
    expect(ws.sent.filter((s) => s.includes('"ping"'))).toHaveLength(1);
    c.disconnect();
    vi.advanceTimersByTime(120_000);
    expect(ws.sent.filter((s) => s.includes('"ping"'))).toHaveLength(1);
  });

  // F-R4.19: the highest-seen sequence is never lowered, so after the server
  // restarted (new hub session, numbering from 1) the client keeps asking to
  // resume from the old, much higher number; the server then neither replays
  // nor reports a gap, and events missed during later blips are lost silently.
  it.skip("starts counting again when the server says resync.required (F-R4.19)", async () => {
    const c = new WsClient("/api/v1/ws");
    const ws = await online(c);
    ws.recv({ type: "message.new", seq: 500, data: {} });
    ws.recv({ type: "resync.required", seq: 1, data: { reason: "evicted" } });
    c.connect("t2").catch(() => undefined);
    expect(FakeWS.instances.at(-1)!.url.searchParams.get("last_seq")).toBe("1");
  });

  // F-R4.20: same class as F-R3.27 on the public socket.
  it.skip("survives a malformed frame and a throwing listener (F-R4.20)", async () => {
    const c = new WsClient("/api/v1/ws");
    const ws = await online(c);
    const got: string[] = [];
    c.on("typing", () => {
      throw new Error("listener bug");
    });
    c.on("typing", () => got.push("second"));
    expect(() => ws.recv("{not json")).not.toThrow();
    expect(() => ws.recv({ type: "typing", seq: 9, data: {} })).not.toThrow();
    expect(got).toEqual(["second"]);
  });
});
