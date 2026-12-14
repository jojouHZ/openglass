// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package relay

import (
	"testing"
	"time"
)

// R2.3 guard (F-R2.7): a resuming client that stops draining its socket must
// not hold the relay-wide mutex. onResume currently flushes the offline buffer
// with a blocking send while holding r.mu.
func TestRelay_StalledResumeDoesNotHoldGlobalLock(t *testing.T) {
	t.Skip("F-R2.7: reproduces today; enable when relay sends stop blocking under r.mu")
	_, st, rl := newTestRelay(t)
	ua, ub := mkUser(t, st, "sa@x"), mkUser(t, st, "sb@x")
	s := &session{
		id: "s1", a: ua.ID, b: ub.ID, state: stEstablished,
		resumeTok: map[string]string{ub.ID: "tok"},
		buf: map[string][]envelope{ub.ID: {
			{seq: 1, blob: "x"}, {seq: 2, blob: "y"}, {seq: 3, blob: "z"},
		}},
		grace: map[string]*time.Timer{},
	}
	rl.mu.Lock()
	rl.sessions[s.id] = s
	rl.mu.Unlock()

	c := &conn{send: make(chan Frame, 1), done: make(chan struct{}), userID: ub.ID}
	go rl.onResume(c, "s1", "tok") // the writer never drains c.send
	defer close(c.done)            // releases the blocked send at the end

	time.Sleep(150 * time.Millisecond) // let onResume reach the blocking send
	got := make(chan struct{})
	go func() {
		rl.mu.Lock()
		rl.mu.Unlock() //nolint:staticcheck // the acquire itself is the probe
		close(got)
	}()
	select {
	case <-got:
	case <-time.After(700 * time.Millisecond):
		t.Fatal("relay mutex is held by a resume blocked on a stalled client")
	}
}

// Same invariant through the easiest door: error replies. Any authenticated
// client can send frames the relay answers with relay.error; if it never reads
// them, the reply send blocks inside onSend while r.mu is held.
func TestRelay_StalledErrorReplyDoesNotHoldGlobalLock(t *testing.T) {
	t.Skip("F-R2.7: reproduces today; enable when relay sends stop blocking under r.mu")
	_, st, rl := newTestRelay(t)
	u := mkUser(t, st, "flood@x")
	c := &conn{send: make(chan Frame, 1), done: make(chan struct{}), userID: u.ID}
	go func() {
		for i := 0; i < 5; i++ {
			rl.onSend(c, "no-such-session", "x") // answers relay.error not_found
		}
	}()
	defer close(c.done)

	time.Sleep(150 * time.Millisecond)
	got := make(chan struct{})
	go func() {
		rl.mu.Lock()
		rl.mu.Unlock() //nolint:staticcheck // the acquire itself is the probe
		close(got)
	}()
	select {
	case <-got:
	case <-time.After(700 * time.Millisecond):
		t.Fatal("relay mutex is held by an error reply blocked on a client that does not read")
	}
}
