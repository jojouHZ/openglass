// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment happy-dom

// BUG-24: private trust must not outlive the contact. When a mutual contact
// disappears from the contact list — removed by me, or by them (ws event) —
// the host tells the private module to end that peer.

import { nextTick, reactive } from "vue";
import { describe, expect, it, vi } from "vitest";

import { wirePrivateContacts } from "./privateBoot";

const contact = (id: string) => ({ user: { id } });

describe("private session follows the contact list", () => {
  it("ends the peer when a contact disappears, and only then", async () => {
    const endPeer = vi.fn();
    const contacts = reactive({ list: [contact("a"), contact("b")] });
    wirePrivateContacts({ endPeer }, contacts);

    contacts.list = [contact("a"), contact("b"), contact("c")]; // someone added
    await nextTick();
    expect(endPeer).not.toHaveBeenCalled();

    contacts.list = [contact("a"), contact("c")]; // b removed
    await nextTick();
    expect(endPeer).toHaveBeenCalledTimes(1);
    expect(endPeer).toHaveBeenCalledWith("b");
  });

  it("does not treat the first load as a removal", async () => {
    const endPeer = vi.fn();
    const contacts = reactive({ list: [] as ReturnType<typeof contact>[] });
    wirePrivateContacts({ endPeer }, contacts);
    contacts.list = [contact("a")];
    await nextTick();
    expect(endPeer).not.toHaveBeenCalled();
  });
});
