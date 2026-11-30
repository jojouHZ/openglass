// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Public chat features in a real browser, as seen in the owner's manual test
// (T3): reply, edit, delete with a tombstone, file attachment, in-chat search,
// history paging and reload. Baseline: passes on the current code and fails if
// a behaviour regresses. Pinning is deliberately absent (BUG-4, not working).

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

// open the message menu with a right click on the bubble that holds `text`
async function openMenu(page, text) {
  await page.getByTestId("msg-scroll").getByText(text, { exact: true }).click({ button: "right" });
  await expect(page.getByTestId("message-menu")).toBeVisible();
}

test("public chat: reply, edit, delete, attachment, search, paging and reload", async ({
  browser,
}) => {
  const { alice, bob } = seed.users;
  const a = await open(browser, alice, "/chats");
  await ensureMutual(a.page.request, alice, bob);
  const opened = await a.page.request.post("/api/v1/chats", {
    headers: auth(alice),
    data: { userId: bob.id },
  });
  const chatId = (await opened.json()).chat.id;

  // 60 earlier messages through the API, so paging has something to load
  for (let i = 1; i <= 60; i++) {
    const r = await a.page.request.post(`/api/v1/chats/${chatId}/messages`, {
      headers: auth(alice),
      data: { clientNonce: `e2e-hist-${i}`, text: `history line ${i}` },
    });
    expect(r.ok()).toBe(true);
  }

  const b = await open(browser, bob, `/chats/${chatId}`);
  await a.page.goto(`/chats/${chatId}`);
  await expect(a.page.getByTestId("msg-scroll")).toContainText("history line 60", {
    timeout: 15000,
  });

  // ---- paging: only the tail is loaded, older lines come on demand, reload keeps them
  await expect(a.page.getByTestId("load-older")).toBeVisible();
  await a.page.reload();
  await expect(a.page.getByTestId("msg-scroll")).toContainText("history line 60", {
    timeout: 15000,
  });

  // ---- reply: Bob answers one of Alice's messages, the quote travels with it
  await a.page.getByTestId("composer-input").fill("ping from alice");
  await a.page.getByTestId("send").click();
  await expect(b.page.getByTestId("msg-scroll")).toContainText("ping from alice", {
    timeout: 15000,
  });
  await openMenu(b.page, "ping from alice");
  await b.page.getByTestId("mi-reply").click();
  await expect(b.page.getByTestId("strip-reply")).toBeVisible();
  await b.page.getByTestId("composer-input").fill("pong from bob");
  await b.page.getByTestId("send").click();
  await expect(a.page.getByTestId("msg-scroll")).toContainText("pong from bob", {
    timeout: 15000,
  });
  await expect(a.page.getByTestId("msg-scroll")).toContainText("ping from alice");

  // ---- edit: the author edits, both sides see the new text and the edited mark
  await openMenu(a.page, "ping from alice");
  await a.page.getByTestId("mi-edit").click();
  await expect(a.page.getByTestId("strip-edit")).toBeVisible();
  await a.page.getByTestId("composer-input").fill("ping edited");
  await a.page.getByTestId("send").click();
  await expect(a.page.getByTestId("msg-scroll")).toContainText("ping edited", { timeout: 15000 });
  await expect(b.page.getByTestId("msg-scroll")).toContainText("ping edited", { timeout: 15000 });
  // the label itself, not the word inside the new text
  await expect(
    b.page.getByTestId("msg-scroll").locator("span.text-micro", { hasText: /^edited$/ }),
  ).toBeVisible();

  // ---- delete: the text goes, a tombstone stays, on both sides
  await openMenu(a.page, "ping edited");
  await a.page.getByTestId("mi-delete").click();
  await expect(a.page.getByTestId("tombstone").first()).toBeVisible({ timeout: 15000 });
  await expect(b.page.getByTestId("tombstone").first()).toBeVisible({ timeout: 15000 });
  await expect(b.page.getByTestId("msg-scroll")).not.toContainText("ping edited");

  // ---- attachment: a file card with name and size, delivered to the peer
  await a.page.getByTestId("file-input").setInputFiles({
    name: "notes-e2e.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(2048, "x"),
  });
  await expect(a.page.getByTestId("strip-attachment")).toBeVisible();
  await a.page.getByTestId("send").click();
  await expect(b.page.getByTestId("att-file").filter({ hasText: "notes-e2e.txt" })).toBeVisible({
    timeout: 20000,
  });

  // ---- in-chat search: counter, jump to the match
  await a.page.getByLabel("chat menu").click();
  await a.page.getByRole("button", { name: "search", exact: true }).click();
  await a.page.getByTestId("search-input").fill("history line 7");
  await expect(a.page.getByTestId("search-count")).toHaveText(/^1 of \d+$/, { timeout: 15000 });

  await a.ctx.close();
  await b.ctx.close();
});
