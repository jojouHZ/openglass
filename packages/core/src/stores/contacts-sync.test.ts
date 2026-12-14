// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// R4.4 guards: contact lists stay consistent whatever order REST answers and
// realtime events arrive in.

import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiRequestError, type ApiClient, type Contact, type User } from "../api/client";
import { bindApiClient, useContactsStore } from "../index";

const user = (id: string): User => ({ id, displayName: id, tag: `${id}#1`, avatarUrl: null, createdAt: "2026-01-01T00:00:00Z" }) as User;
const contact = (id: string): Contact => ({ user: user(id), mutual: true, addedAt: "2026-12-16T00:00:00Z" }) as Contact;
const notFound = () => new ApiRequestError(404, { code: "not_found", message: "gone" });

function setup(contacts: Partial<ApiClient["contacts"]>) {
  bindApiClient({ contacts } as unknown as ApiClient);
  setActivePinia(createPinia());
  return useContactsStore();
}

beforeEach(() => setActivePinia(createPinia()));

describe("contacts store", () => {
  it("an incoming request event twice is one request; acceptance clears both lists", () => {
    const s = setup({});
    s.onContactRequest(user("a"), "t");
    s.onContactRequest(user("a"), "t");
    expect(s.incoming).toHaveLength(1);
    s.outgoing.push({ user: user("a"), createdAt: "t" } as never);
    s.onContactAccepted(user("a"));
    s.onContactAccepted(user("a"));
    expect(s.list.map((c) => c.user.id)).toEqual(["a"]);
    expect(s.incoming).toHaveLength(0);
    expect(s.outgoing).toHaveLength(0);
  });

  it("crossing requests converge to one contact however the answer and the event interleave", async () => {
    const s = setup({
      request: vi.fn(async () => ({ relationship: "contact_mutual", contact: contact("b") })) as never,
    });
    s.onContactAccepted(user("b")); // the event wins the race
    await s.sendRequest("b"); // then the REST answer arrives
    expect(s.list.filter((c) => c.user.id === "b")).toHaveLength(1);
  });

  it("removing a contact that is already gone still clears it locally", async () => {
    const s = setup({
      remove: vi.fn(async () => {
        throw notFound();
      }) as never,
    });
    s.list.push(contact("c"));
    await s.remove("c");
    expect(s.list).toHaveLength(0);
  });

  it("a removal event drops the contact and nothing else", () => {
    const s = setup({});
    s.list.push(contact("d"), contact("e"));
    s.onContactRemoved("d");
    expect(s.list.map((c) => c.user.id)).toEqual(["e"]);
  });

  // F-R4.15: a refresh that began before an event overwrites the event's
  // effect when its (older) answer lands.
  it.skip("a stale refresh answer does not erase a contact an event just added (F-R4.15)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const s = setup({
      list: vi.fn(async () => {
        await gate;
        return { contacts: [] };
      }) as never,
      listRequests: vi.fn(async () => ({ incoming: [], outgoing: [] })) as never,
    });
    const refreshing = s.refresh();
    s.onContactAccepted(user("f"));
    release();
    await refreshing;
    expect(s.list.map((c) => c.user.id)).toContain("f");
  });

  // F-R4.16: accepting or declining a request the other side already
  // withdrew fails with 404 and leaves the dead request on screen.
  it.skip("a 404 on accept drops the stale incoming request (F-R4.16)", async () => {
    const s = setup({
      acceptRequest: vi.fn(async () => {
        throw notFound();
      }) as never,
    });
    s.incoming.push({ user: user("g"), createdAt: "t" } as never);
    await s.accept("g").catch(() => undefined);
    expect(s.incoming).toHaveLength(0);
  });
});
