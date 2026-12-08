// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// BUG-25: an expired access token must not surface as a failed screen. The
// transport refreshes once through the registered handler and retries.

import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpTransport } from "./transport";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const unauthorized = () => json(401, { error: { code: "unauthorized", message: "expired" } });

afterEach(() => vi.unstubAllGlobals());

function setup(responses: Response[], handler: (() => Promise<boolean>) | null) {
  const fetchMock = vi.fn(async () => responses.shift()!);
  vi.stubGlobal("fetch", fetchMock);
  const t = new HttpTransport("/api/v1", () => "tok", () => handler);
  return { t, fetchMock };
}

describe("401 refresh and retry", () => {
  it("refreshes once and retries the request", async () => {
    const handler = vi.fn(async () => true);
    const { t, fetchMock } = setup([unauthorized(), json(200, { ok: 1 })], handler);
    await expect(t.request({ method: "GET", path: "/users/u1" })).resolves.toEqual({ ok: 1 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces the 401 when the refresh fails", async () => {
    const { t, fetchMock } = setup([unauthorized()], async () => false);
    await expect(t.request({ method: "GET", path: "/users/u1" })).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries only once", async () => {
    const handler = vi.fn(async () => true);
    const { t, fetchMock } = setup([unauthorized(), unauthorized()], handler);
    await expect(t.request({ method: "GET", path: "/users/u1" })).rejects.toMatchObject({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("never refreshes for the auth endpoints themselves", async () => {
    const handler = vi.fn(async () => true);
    const { t } = setup([unauthorized()], handler);
    await expect(t.request({ method: "POST", path: "/auth/refresh" })).rejects.toMatchObject({ status: 401 });
    expect(handler).not.toHaveBeenCalled();
  });

  it("without a handler a 401 is simply an error", async () => {
    const { t } = setup([unauthorized()], null);
    await expect(t.request({ method: "GET", path: "/users/u1" })).rejects.toMatchObject({ status: 401 });
  });
});
