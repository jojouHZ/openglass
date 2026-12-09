// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Contact removal in a real browser (manual test T8.1/T8.2): the direct chat
// stays for both sides as an archive with a system line, sending is off,
// retracting an own message still works, the server refuses an edit.
// Uses the Bob-Carol pair, which no other spec depends on.

import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const seed = JSON.parse(readFileSync(path.join(__dirname, ".e2e-state.json"), "utf8"));

test.setTimeout(180000);
test.use({ actionTimeout: 15000 });

async function open(browser, user, route = "/chats") {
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
  await page.goto(route);
  return { ctx, page };
}

const auth = (u) => ({ Authorization: `Bearer ${u.accessToken}` });

async function ensureMutual(request, a, b) {
  await request.post("/api/v1/contacts", { headers: auth(a), data: { userId: b.id } });
  await request.post(`/api/v1/contacts/requests/${a.id}/accept`, { headers: auth(b) });
}

async function openMenu(page, text) {
  await page.getByTestId("msg-scroll").getByText(text, { exact: true }).click({ button: "right" });
  await expect(page.getByTestId("message-menu")).toBeVisible();
}

test("contact removal: both sides keep an archive, sending is off, retract still works", async ({
  browser,
}) => {
  const { bob, carol } = seed.users;
  const b = await open(browser, bob, "/chats");
  await ensureMutual(b.page.request, bob, carol);
  const opened = await b.page.request.post("/api/v1/chats", {
    headers: auth(bob),
    data: { userId: carol.id },
  });
  const chatId = (await opened.json()).chat.id;
  const sent = await b.page.request.post(`/api/v1/chats/${chatId}/messages`, {
    headers: auth(bob),
    data: { clientNonce: "e2e-archive-1", text: "before the removal" },
  });
  expect(sent.ok()).toBe(true);
  const messageId = (await sent.json()).message.id;

  const c = await open(browser, carol, `/chats/${chatId}`);
  await expect(c.page.getByTestId("msg-scroll")).toContainText("before the removal", {
    timeout: 15000,
  });

  // ---- Bob removes Carol from her profile, with a confirmation
  await b.page.goto(`/contacts/${carol.id}`);
  await b.page.getByTestId("action-remove").click();
  await b.page.getByTestId("confirm-action").click();
  await expect(b.page.getByTestId("action-add")).toBeVisible({ timeout: 15000 });

  // ---- the chat is an archive for both: a system line, no sending
  await b.page.goto(`/chats/${chatId}`);
  await expect(b.page.getByTestId("msg-scroll")).toContainText("new messages are turned off", {
    timeout: 15000,
  });
  await expect(b.page.getByTestId("msg-scroll")).toContainText("stays as an archive");
  await expect(c.page.getByTestId("msg-scroll")).toContainText("removed you from contacts", {
    timeout: 15000,
  });
  await expect(c.page.getByTestId("msg-scroll")).toContainText("stays as an archive");
  const refused = await b.page.request.post(`/api/v1/chats/${chatId}/messages`, {
    headers: auth(bob),
    data: { clientNonce: "e2e-archive-2", text: "still there?" },
  });
  expect(refused.ok()).toBe(false);

  // ---- retract works in the archive, edit and pin are not offered
  await openMenu(b.page, "before the removal");
  // the menu offers neither edit nor pin in an archive (BUG-30), and the server refuses an edit
  await expect(b.page.getByTestId("mi-edit")).toHaveCount(0);
  await expect(b.page.getByTestId("mi-pin")).toHaveCount(0);
  const edit = await b.page.request.patch(`/api/v1/chats/${chatId}/messages/${messageId}`, {
    headers: auth(bob),
    data: { text: "edited in the archive" },
  });
  expect(edit.ok()).toBe(false);
  await b.page.getByTestId("mi-delete").click();
  await expect(b.page.getByTestId("tombstone").first()).toBeVisible({ timeout: 15000 });
  await expect(c.page.getByTestId("tombstone").first()).toBeVisible({ timeout: 15000 });

  await b.ctx.close();
  await c.ctx.close();
});
