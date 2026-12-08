// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Shared helpers for the multi-user private-layer specs: seeded sign-in,
// contacts and direct chats through the API, the two-sided device ritual and
// a live private session between two pages.

import { expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const seed = JSON.parse(readFileSync(path.join(__dirname, ".e2e-state.json"), "utf8"));

export const auth = (u) => ({ Authorization: `Bearer ${u.accessToken}` });

export async function ensureMutual(request, a, b) {
  await request.post("/api/v1/contacts", { headers: auth(a), data: { userId: b.id } });
  await request.post(`/api/v1/contacts/requests/${a.id}/accept`, { headers: auth(b) });
}

export async function directChat(request, a, b) {
  const r = await request.post("/api/v1/chats", { headers: auth(a), data: { userId: b.id } });
  return (await r.json()).chat.id;
}

// sign the user in and return the key id the page publishes for its device
export async function openPage(browser, user, route) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on("pageerror", (err) => console.error(`[${user.tag}] pageerror:`, err.message));
  await page.goto("/");
  await page.evaluate((u) => {
    localStorage.setItem(
      "og.session",
      JSON.stringify({
        accessToken: u.accessToken,
        refreshToken: u.refreshToken,
        user: {
          id: u.id,
          displayName: u.displayName,
          tag: u.tag,
          avatarUrl: null,
          createdAt: new Date().toISOString(),
        },
        email: u.email,
      }),
    );
  }, user);
  const published = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      r.url().endsWith("/users/me/identity-keys") &&
      r.request().headers().authorization === `Bearer ${user.accessToken}`,
  );
  await page.goto(route);
  const keyId = (await (await published).json()).key.keyId;
  return { ctx, page, keyId };
}

// the device-pair ritual from both sides, as in the manual test
export async function verifyPair(x, y) {
  for (const [me, other] of [
    [x, y],
    [y, x],
  ]) {
    await me.page.getByTestId("private-toggle").click();
    await me.page.getByTestId("confirm-action").click();
    await expect(me.page.getByTestId("device-verification")).toBeVisible();
    await expect(me.page.getByTestId("verification-fingerprint")).toBeVisible();
  }
  const sx = await x.page.getByTestId("verification-fingerprint").textContent();
  const sy = await y.page.getByTestId("verification-fingerprint").textContent();
  expect(sx.trim()).toBe(sy.trim());
  for (const me of [x, y]) {
    await me.page.getByTestId("verification-confirm").click();
    await expect(me.page.getByTestId("device-verification")).not.toBeVisible();
  }
}

// `from` invites, `to` accepts; both end in a live session
export async function startSession(from, to) {
  // one action: the switch opens the start sheet, its button sends the invite
  await from.page.getByTestId("private-toggle").click();
  await from.page.getByTestId("sheet-start").click();
  await expect(from.page.getByTestId("invite-waiting")).toBeVisible();
  // the invitee, still on the public layer, accepts from the invite card
  await expect(to.page.getByTestId("private-invite-card")).toBeVisible();
  await to.page.getByTestId("private-accept").click();
  await expect(from.page.getByTestId("priv-input")).toBeEnabled({ timeout: 15000 });
  await expect(to.page.getByTestId("priv-input")).toBeEnabled({ timeout: 15000 });
}
