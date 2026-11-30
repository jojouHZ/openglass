// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Groups in a real browser, as seen in the owner's manual test (T4): create
// from the contacts screen, invitations that become memberships only after
// accepting, live messages between members, and owner management (rights,
// rename, ownership transfer, leaving). The baseline passes on the current
// code and fails if any of these behaviours regress.

import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const seed = JSON.parse(readFileSync(path.join(__dirname, ".e2e-state.json"), "utf8"));

test.setTimeout(180000);
// a missing element fails fast at its own step instead of eating the test budget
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

// Earlier specs leave the seeded users in different contact states, so the
// groups spec sets up its own mutual contacts through the API (idempotent:
// "already contacts" and "request already pending" answers are fine).
async function ensureMutual(request, a, b) {
  await request.post("/api/v1/contacts", { headers: auth(a), data: { userId: b.id } });
  await request.post(`/api/v1/contacts/requests/${a.id}/accept`, { headers: auth(b) });
  const list = await (await request.get("/api/v1/contacts", { headers: auth(a) })).json();
  expect(list.contacts.some((c) => c.user.id === b.id)).toBe(true);
}

// close the member sheet with its own button and wait until it is gone, so the
// next click is never intercepted by the overlay
async function closeSheet(page) {
  await page.getByTestId("member-sheet").getByRole("button", { name: "close", exact: true }).click();
  await expect(page.getByTestId("member-sheet")).toBeHidden();
}

test("group: create, invitations, accept, live messages, then owner management", async ({
  browser,
}) => {
  const { alice, bob, carol } = seed.users;
  const title = `e2e crew ${Date.now().toString(36)}`;
  const a = await open(browser, alice, "/contacts");
  await ensureMutual(a.page.request, alice, bob);
  await ensureMutual(a.page.request, alice, carol);
  await a.page.reload();

  // ---- create from the contacts screen (the whole row is the tap target)
  await a.page.getByTestId("new-group").click();
  await a.page.getByPlaceholder("ops room").fill(title);
  await a.page.getByTestId("member-row").filter({ hasText: bob.displayName }).click();
  await a.page.getByTestId("member-row").filter({ hasText: carol.displayName }).click();
  await expect(a.page.getByTestId("member-count")).toContainText("2 selected");
  await a.page.getByTestId("create").click();
  await expect(a.page).toHaveURL(/\/chats\/[0-9a-f-]{36}$/);
  const chatId = a.page.url().split("/").pop();

  // ---- invited, not members, until they accept
  const b = await open(browser, bob, "/chats");
  const c = await open(browser, carol, "/chats");
  for (const p of [b.page, c.page]) {
    await expect(p.getByTestId("group-invite")).toContainText(title, { timeout: 15000 });
  }
  const before = await b.page.request.get(`/api/v1/chats/${chatId}`, { headers: auth(bob) });
  expect(before.status()).toBe(404);
  await b.page.getByTestId("invite-accept").click();
  await c.page.getByTestId("invite-accept").click();
  for (const p of [b.page, c.page]) {
    await expect(p.getByTestId("chat-item").filter({ hasText: title })).toBeVisible({
      timeout: 15000,
    });
  }

  // ---- the owner sees all three members, live
  await a.page.goto(`/groups/${chatId}/manage`);
  await expect(a.page.getByTestId("member-count")).toContainText("3 members", { timeout: 15000 });

  // ---- live messages in both directions
  await b.page.getByTestId("chat-item").filter({ hasText: title }).click();
  await a.page.goto(`/chats/${chatId}`);
  await a.page.getByTestId("composer-input").fill("hello crew");
  await a.page.getByTestId("send").click();
  await expect(b.page.getByTestId("msg-scroll")).toContainText("hello crew", { timeout: 15000 });
  await b.page.getByTestId("composer-input").fill("hello owner");
  await b.page.getByTestId("send").click();
  await expect(a.page.getByTestId("msg-scroll")).toContainText("hello owner", { timeout: 15000 });

  // ---- rights: the owner grants Bob the pin right
  await a.page.goto(`/groups/${chatId}/manage`);
  await a.page
    .getByTestId("member-row")
    .filter({ hasText: bob.displayName })
    .getByTestId("member-manage")
    .click();
  await a.page.getByTestId("right-pinMessages").click();
  await expect
    .poll(
      async () => {
        const r = await a.page.request.get(`/api/v1/chats/${chatId}`, { headers: auth(alice) });
        const chat = (await r.json()).chat;
        return chat.members.find((m) => m.user.id === bob.id)?.rights?.pinMessages;
      },
      { timeout: 15000 },
    )
    .toBe(true);
  await closeSheet(a.page);

  // ---- rename
  await a.page.getByTestId("edit-name").click();
  await a.page.getByLabel("group name").fill(`${title} renamed`);
  await a.page.getByTestId("title-save").click();
  await expect(a.page.getByTestId("group-title")).toHaveText(`${title} renamed`, {
    timeout: 15000,
  });

  // ---- transfer ownership to Bob, then the old owner leaves
  await a.page
    .getByTestId("member-row")
    .filter({ hasText: bob.displayName })
    .getByTestId("member-manage")
    .click();
  await a.page.getByTestId("transfer").click();
  await a.page.getByTestId("confirm-action").click();
  await expect
    .poll(
      async () => {
        const r = await a.page.request.get(`/api/v1/chats/${chatId}`, { headers: auth(alice) });
        const chat = (await r.json()).chat;
        return chat.members.find((m) => m.user.id === bob.id)?.role;
      },
      { timeout: 15000 },
    )
    .toBe("owner");
  // the member sheet re-opens on the new owner; close it before leaving
  await closeSheet(a.page);
  await a.page.getByTestId("leave-group").click();
  await a.page.getByTestId("confirm-action").click();
  await expect(a.page).toHaveURL(/\/chats$/, { timeout: 15000 });
  const gone = await a.page.request.get(`/api/v1/chats/${chatId}`, { headers: auth(alice) });
  expect(gone.status()).toBe(404);

  await a.ctx.close();
  await b.ctx.close();
  await c.ctx.close();
});
