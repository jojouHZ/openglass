// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const seed = JSON.parse(readFileSync(new URL(".e2e-state.json", import.meta.url), "utf8"));

async function command(page, method, ...args) {
  return page.evaluate(async ({ method, args }) => {
    const provides = document.querySelector("#app").__vue_app__._context.provides;
    const remote = Reflect.ownKeys(provides).map((key) => provides[key])
      .find((value) => typeof value?.watchVerification === "function");
    if (!remote) throw new Error("private remote unavailable");
    if (method.startsWith("watch")) {
      let view;
      const off = remote[method](...args, (snapshot) => { view = snapshot; });
      off();
      return view;
    }
    return remote[method](...args);
  }, { method, args });
}

async function signIn(page, user) {
  await page.goto("/");
  await page.evaluate((user) => {
    localStorage.setItem("og.session", JSON.stringify({
      accessToken: user.accessToken,
      refreshToken: user.refreshToken,
      user: { id: user.id, displayName: user.displayName, tag: user.tag, avatarUrl: null },
      email: user.email,
    }));
  }, user);
  const publishing = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith("/users/me/identity-keys") && response.request().headers().authorization === `Bearer ${user.accessToken}`).then(async (response) => {
    expect(response.ok()).toBe(true);
    return (await response.json()).key.keyId;
  });
  await page.goto(`/chats/${seed.chatId}`);
  await expect(page.getByTestId("private-toggle")).toBeVisible();
  return publishing;
}

test("device-pair ritual survives reload and authenticates a new volatile session", async ({ browser }) => {
  test.setTimeout(90000);
  const aContext = await browser.newContext();
  const bContext = await browser.newContext();
  try {
    const a = await aContext.newPage();
    const b = await bContext.newPage();
    const aKeyId = await signIn(a, seed.users.alice);
    const bKeyId = await signIn(b, seed.users.bob);
    for (const [page, peer, keyId] of [[a, seed.users.bob, bKeyId], [b, seed.users.alice, aKeyId]]) {
      await page.getByTestId("private-toggle").click();
      await page.getByTestId("confirm-action").click();
      await expect(page.getByTestId("device-verification")).toBeVisible();
      await expect(page.getByTestId("verification-fingerprint")).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/chats/${seed.chatId}$`));
      expect((await command(page, "watchVerification", peer.id)).state).toBe("pending");
    }
    const av = await command(a, "watchVerification", seed.users.bob.id);
    const bv = await command(b, "watchVerification", seed.users.alice.id);
    expect(av.fingerprint).toEqual(bv.fingerprint);
    await a.getByTestId("verification-confirm").click();
    await b.getByTestId("verification-confirm").click();
    await expect(a.getByTestId("device-verification")).not.toBeVisible();
    await expect(b.getByTestId("device-verification")).not.toBeVisible();
    await a.reload();
    await b.reload();
    await expect(a.getByTestId("private-toggle")).toBeVisible();
    await expect(b.getByTestId("private-toggle")).toBeVisible();
    for (const [page, peer] of [[a, seed.users.bob], [b, seed.users.alice]]) {
      await expect.poll(async () => (await command(page, "watchVerification", peer.id)).state).toBe("verified");
      expect(await command(page, "watchActiveSessions")).toEqual([]);
    }
    await a.getByTestId("composer-input").fill("public draft stays public");
    // no private look until an invite exists
    await a.getByTestId("private-toggle").click();
    await expect(a.getByTestId("private-sheet")).toBeVisible();
    await expect(a.getByTestId("private-layer")).not.toBeVisible();
    await a.getByTestId("sheet-start").click();
    await expect(a.getByTestId("private-layer")).toBeVisible();
    await expect(a.getByTestId("composer-input")).not.toBeVisible();
    await expect(b.getByTestId("private-invite-card")).toBeVisible();
    const invite = (await command(b, "watchInvites")).incoming[0];
    await b.getByTestId("private-accept").click();
    for (const page of [a, b]) {
      await expect.poll(async () => (await command(page, "watchActiveSessions"))[0]?.status).toBe("verified");
    }
    const publicSends = [];
    a.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/messages")) publicSends.push(request.postData() ?? "");
    });
    await a.getByTestId("priv-input").fill("volatile browser test");
    await a.getByTestId("priv-send").click();
    await expect(b.getByTestId("priv-scroll")).toContainText("volatile browser test");
    expect(publicSends.some((body) => body.includes("volatile browser test"))).toBe(false);
    await expect(a).toHaveURL(new RegExp(`/chats/${seed.chatId}$`));
    // turning the layer off ends a live session, so it asks first
    await a.getByTestId("private-toggle").click();
    await a.getByTestId("confirm-action").click();
    await expect(a.getByTestId("msg-scroll")).not.toContainText("volatile browser test");
    await expect(a.getByTestId("composer-input")).toHaveValue("public draft stays public");
    await a.reload();
    await expect(a.getByTestId("private-toggle")).toBeVisible();
    expect(await command(a, "watchActiveSessions")).toEqual([]);
    await expect.poll(async () => (await command(a, "watchVerification", seed.users.bob.id)).state).toBe("verified");
    const stores = await a.evaluate(async () => new Promise((resolve, reject) => {
      const request = indexedDB.open("openglass-private");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const names = Array.from(db.objectStoreNames);
        db.close();
        resolve(names);
      };
    }));
    expect(stores.sort()).toEqual(["identity", "pins"]);
    await command(a, "teardown");
    expect(await a.evaluate(async () => (await indexedDB.databases()).map((db) => db.name))).not.toContain("openglass-private");
    expect(await command(a, "watchActiveSessions")).toEqual([]);
    expect((await command(a, "watchVerification", seed.users.bob.id)).state).toBe("unverified");
    await command(b, "teardown");
    await signIn(a, seed.users.bob);
    await expect.poll(async () => (await command(a, "watchVerification", seed.users.alice.id)).state).toBe("unverified");
    expect(await command(a, "watchActiveSessions")).toEqual([]);
    await command(a, "teardown");
  } finally {
    await aContext.close();
    await bContext.close();
  }
});

test("a revoked device key turns the contact's shield into 'key changed' (BUG-9)", async ({ browser }) => {
  test.setTimeout(90000);
  const aContext = await browser.newContext();
  const bContext = await browser.newContext();
  try {
    const a = await aContext.newPage();
    const b = await bContext.newPage();
    const aKeyId = await signIn(a, seed.users.alice);
    await signIn(b, seed.users.bob);
    // both sides run the ritual; there is no device picker, the newest device is checked
    for (const page of [a, b]) {
      await page.getByTestId("private-toggle").click();
      await page.getByTestId("confirm-action").click();
      await expect(page.getByTestId("device-verification")).toBeVisible();
      await expect(page.getByTestId("verification-device")).toHaveCount(0);
      await expect(page.getByTestId("verification-fingerprint")).toBeVisible();
    }
    await a.getByTestId("verification-confirm").click();
    await b.getByTestId("verification-confirm").click();
    // the pin is written before the ritual closes; reload only after that
    await expect(a.getByTestId("device-verification")).not.toBeVisible();
    await expect(b.getByTestId("device-verification")).not.toBeVisible();
    await b.reload();
    await expect(b.getByTestId("private-toggle")).toBeVisible();
    await expect.poll(async () => (await command(b, "watchVerification", seed.users.alice.id)).state).toBe("verified");

    // Alice's device goes away (the server revokes keys on sign-out the same way)
    const revoked = await a.request.delete(`/api/v1/users/me/identity-keys/${aKeyId}`, {
      headers: { Authorization: `Bearer ${seed.users.alice.accessToken}` },
    });
    expect(revoked.status()).toBe(204);

    // Bob sees it without opening any ritual
    await b.reload();
    await expect(b.getByTestId("private-toggle")).toBeVisible();
    await expect.poll(async () => (await command(b, "watchVerification", seed.users.alice.id)).state).toBe("key-changed");
    await command(a, "teardown");
    await command(b, "teardown");
  } finally {
    await aContext.close();
    await bContext.close();
  }
});
