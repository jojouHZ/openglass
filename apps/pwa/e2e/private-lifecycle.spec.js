// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// S3 in real browsers: a live private session survives leaving the chat
// (BUG-23), switching the layer off asks first (BUG-16/22), the session dies
// with the contact (BUG-24), and an invite from someone this device has not
// verified is explained rather than dropped (BUG-10/11).
//
// Pages move between chats through the app's own buttons: a reload ends a
// volatile private session by design.

import { test, expect } from "@playwright/test";
import {
  ensureMutual,
  directChat,
  openPage,
  verifyPair,
  startSession,
  seed,
  auth,
} from "./private-helpers.js";

test.setTimeout(240000);
test.use({ actionTimeout: 20000 });

test("a live session survives leaving the chat, asks before ending, and dies with the contact", async ({
  browser,
}) => {
  const { bob, carol } = seed.users;
  const setup = await browser.newContext();
  await ensureMutual(setup.request, bob, carol);
  const chat = await directChat(setup.request, bob, carol);
  await setup.close();

  const B = await openPage(browser, bob, `/chats/${chat}`);
  const C = await openPage(browser, carol, `/chats/${chat}`);
  for (const p of [B, C]) await expect(p.page.getByTestId("private-toggle")).toBeVisible({ timeout: 60000 });
  await verifyPair(B, C);
  await startSession(B, C);

  // ---- BUG-23: leave the chat and come back, the session is still there
  await B.page.getByRole("button", { name: "back" }).click();
  await B.page.getByTestId("chat-item").filter({ hasText: carol.displayName }).click();
  await expect(B.page.getByTestId("priv-input")).toBeEnabled({ timeout: 15000 });

  // ---- BUG-16/22: the switch asks first, cancel keeps the session
  await B.page.getByTestId("private-toggle").click();
  await expect(B.page.getByTestId("confirm-dialog")).toBeVisible();
  await B.page.getByRole("button", { name: "cancel", exact: true }).click();
  await expect(B.page.getByTestId("confirm-dialog")).toHaveCount(0);
  await expect(B.page.getByTestId("priv-input")).toBeEnabled();

  // ---- BUG-24: Carol removes Bob; Bob's session dies, with an explanation
  const removed = await C.page.request.delete(`/api/v1/contacts/${bob.id}`, { headers: auth(carol) });
  expect(removed.status()).toBe(204);
  await expect(B.page.getByTestId("priv-input")).toHaveCount(0, { timeout: 20000 });
  await expect(B.page.getByTestId("private-ended-note")).toContainText("no longer a contact", {
    timeout: 20000,
  });
  // the pin is gone with the contact: the switch is a "verify device" lock again
  await expect(B.page.getByTestId("private-toggle")).toHaveAttribute("aria-label", "verify device");

  await B.ctx.close();
  await C.ctx.close();
});

test("an invite from a peer this device has not verified is explained, and the inviter is told only that no session started", async ({
  browser,
}) => {
  // the seeded Alice-Bob chat: no other spec leaves a pending invite for this
  // pair (a stale invite would be delivered to the fresh page and hide the
  // invite button)
  const { alice, bob } = seed.users;
  const chat = seed.chatId;
  const A = await openPage(browser, alice, `/chats/${chat}`);
  const C = await openPage(browser, bob, `/chats/${chat}`);
  for (const p of [A, C]) await expect(p.page.getByTestId("private-toggle")).toBeVisible({ timeout: 60000 });

  // only Alice verifies Bob's device; Bob never verifies Alice's
  await A.page.getByTestId("private-toggle").click();
  await expect(A.page.getByTestId("verification-fingerprint")).toBeVisible();
  await A.page.getByTestId("verification-confirm").click();
  await expect(A.page.getByTestId("device-verification")).not.toBeVisible();
  await A.page.getByTestId("private-toggle").click();
  await expect(A.page.getByTestId("start-private")).toBeEnabled({ timeout: 30000 });
  await A.page.getByTestId("start-private").click();
  await A.page.getByTestId("sheet-start").click();

  // Bob is not offered Accept: the card sends her to the verification
  await expect(C.page.getByTestId("private-invite-card")).toBeVisible({ timeout: 20000 });
  await expect(C.page.getByTestId("private-accept")).toHaveCount(0);
  await expect(C.page.getByTestId("private-invite-verify")).toBeVisible();

  // he declines; Alice learns nothing about why
  await C.page.getByTestId("private-decline").click();
  await expect(A.page.getByTestId("invite-waiting")).toHaveCount(0, { timeout: 20000 });
  await expect(A.page.getByTestId("private-declined")).toContainText("couldn't start");
  await expect(A.page.getByTestId("private-declined")).not.toContainText(/verif/i);

  await A.ctx.close();
  await C.ctx.close();
});
