// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package relay

import "testing"

// R2.4 guard: the identity of a relay connection is fixed by its first frame.
// A later "auth" frame carrying another user's token must not switch it, and
// unknown or malformed frames are ignored without killing the connection.
func TestRelay_IdentityCannotBeSwitchedMidConnection(t *testing.T) {
	ts, st, _ := newTestRelay(t)
	ua, ub := mkUser(t, st, "ida@x"), mkUser(t, st, "idb@x")
	befriend(t, st, ua, ub)
	ca, cb := connect(t, ts, ua.ID, "sa"), connect(t, ts, ub.ID, "sb")
	defer func() { _ = ca.Close() }()
	defer func() { _ = cb.Close() }()

	send(t, ca, "auth", map[string]any{"accessToken": "tok-" + ub.ID + "-sb"})
	send(t, ca, "relay.nonsense", map[string]any{"x": 1})
	if err := ca.WriteMessage(1, []byte("{not json")); err != nil {
		t.Fatal(err)
	}
	// still A: inviting B works (it would be a self-invite had A become B)
	sid := invite(t, ca, cb, ub.ID, nil)
	if sid == "" {
		t.Fatal("no session")
	}
}
