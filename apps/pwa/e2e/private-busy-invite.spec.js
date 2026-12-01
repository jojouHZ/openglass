// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Three users in real browsers (manual test T7/T8.0): Carol is in a live
// private session with Bob. Alice's invite is auto-declined as busy (Alice is
// told "can't join right now", Carol finds a "tried to invite you" note, no
// accept button). When Carol herself starts a new session with Alice she must
// confirm ending the current one, and Bob's session ends.
//
// Carol stays in ONE tab and moves between chats without a reload: a reload
// ends a volatile private session by design.

import { test, expect } from "@playwright/test";
import { ensureMutual, directChat, openPage, verifyPair, startSession, seed } from "./private-helpers.js";

test.setTimeout(240000);
test.use({ actionTimeout: 20000 });

test("busy invite is declined for the busy user; starting a second session asks first", async ({
  browser,
}) => {
  const { alice, bob, carol } = seed.users;
  const a0 = await browser.newContext();
  const setup = a0.request;
  await ensureMutual(setup, alice, carol);
  await ensureMutual(setup, bob, carol);
  const acChat = await directChat(setup, alice, carol);
  const bcChat = await directChat(setup, bob, carol);
  await a0.close();

  const A = await openPage(browser, alice, `/chats/${acChat}`);
  const C = await openPage(browser, carol, `/chats/${acChat}`);
  await expect(A.page.getByTestId("private-toggle")).toBeVisible({ timeout: 60000 });
  await expect(C.page.getByTestId("private-toggle")).toBeVisible({ timeout: 60000 });

  // Alice <-> Carol verified first, then Carol moves (no reload) to Bob's chat
  await verifyPair(A, C);
  await C.page.goBack();
  await C.page.getByTestId("chat-item").filter({ hasText: bob.displayName }).click();
  const B = await openPage(browser, bob, `/chats/${bcChat}`);
  await expect(B.page.getByTestId("private-toggle")).toBeVisible({ timeout: 60000 });
  await expect(C.page.getByTestId("private-toggle")).toBeVisible({ timeout: 60000 });
  await verifyPair(B, C);

  // Bob <-> Carol live session
  await startSession(B, C);

  // ---- T7.1: Alice invites busy Carol
  await A.page.getByTestId("private-toggle").click();
  await expect(A.page.getByTestId("start-private")).toBeEnabled({ timeout: 30000 });
  await A.page.getByTestId("start-private").click();
  await A.page.getByTestId("sheet-start").click();
  await expect(A.page.getByTestId("private-declined")).toContainText("can't join", {
    timeout: 20000,
  });

  // Carol was not interrupted; later she finds a note without an accept button
  await expect(C.page.getByTestId("priv-input")).toBeEnabled();
  await C.page.goBack();
  await C.page.getByTestId("chat-item").filter({ hasText: alice.displayName }).click();
  await expect(C.page.getByTestId("private-missed")).toContainText("tried to invite you", {
    timeout: 15000,
  });
  await expect(C.page.getByTestId("private-accept")).toHaveCount(0);

  // ---- T8.0: Carol starts a new session herself and has to confirm
  await C.page.getByTestId("private-toggle").click();
  await expect(C.page.getByTestId("start-private")).toBeEnabled({ timeout: 30000 });
  await C.page.getByTestId("start-private").click();
  await C.page.getByTestId("sheet-start").click();
  await expect(C.page.getByText("End the current private session?")).toBeVisible();
  await C.page.getByRole("button", { name: "End & start" }).click();

  // Bob's session is gone, Alice receives Carol's invite
  await expect(B.page.getByTestId("private-ended")).toBeVisible({ timeout: 15000 });
  // shown as the in-layer invite or, when Alice is on the public layer, as the card
  await expect(
    A.page.getByTestId("invite-incoming").or(A.page.getByTestId("private-invite-card")),
  ).toBeVisible({ timeout: 15000 });

  await A.ctx.close();
  await B.ctx.close();
  await C.ctx.close();
});
