// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package relay

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/jojouHZ/openglass/internal/store"
)

// FuzzDispatch feeds arbitrary client frames to the relay's dispatcher. Frames
// come from untrusted sockets: whatever the bytes are, the relay must never
// panic, and a frame that is not valid JSON is dropped before dispatch (as
// ServeHTTP does). Two mutual contacts are attached so invite/accept/send/
// resume/burn paths are reachable, not just the unknown-session rejects.
func FuzzDispatch(f *testing.F) {
	ctx := context.Background()
	st := store.NewMem()
	a, err := st.CreateUser(ctx, "fuzz-a@example.org")
	if err != nil {
		f.Fatal(err)
	}
	b, err := st.CreateUser(ctx, "fuzz-b@example.org")
	if err != nil {
		f.Fatal(err)
	}
	if _, err := st.RequestContact(ctx, a.ID, b.ID); err != nil {
		f.Fatal(err)
	}
	if _, err := st.RequestContact(ctx, b.ID, a.ID); err != nil {
		f.Fatal(err)
	}

	r := New(validate, testDir{st})
	r.InviteTTL = 20 * time.Millisecond
	r.PeerGrace = 20 * time.Millisecond
	r.MinTTL = time.Second
	f.Cleanup(r.Close)
	newConn := func(uid, sid string) *conn {
		c := &conn{send: make(chan Frame, sendBuf), done: make(chan struct{}), userID: uid, sessionID: sid}
		r.attach(c)
		return c
	}
	ca, cb := newConn(a.ID, "sa"), newConn(b.ID, "sb")
	drain := func() {
		for _, c := range []*conn{ca, cb} {
			for len(c.send) > 0 {
				<-c.send
			}
		}
	}

	seeds := []string{
		`{"type":"ping"}`,
		`{"type":"relay.invite","data":{"toUserId":"` + b.ID + `","ttlSeconds":120,"burnOnRead":true,"strict":false}}`,
		`{"type":"relay.invite","data":{"toUserId":"` + a.ID + `"}}`,
		`{"type":"relay.invite","data":{"toUserId":"` + b.ID + `","ttlSeconds":1e308}}`,
		`{"type":"relay.invite","data":{"toUserId":5,"ttlSeconds":"x"}}`,
		`{"type":"relay.accept","data":{"sessionId":"nope"}}`,
		`{"type":"relay.decline","data":{"sessionId":"nope","reason":"busy"}}`,
		`{"type":"relay.send","data":{"sessionId":"nope","blob":"AAAA"}}`,
		`{"type":"relay.resume","data":{"sessionId":"nope","resumeToken":"t"}}`,
		`{"type":"relay.burn","data":{"sessionId":"nope"}}`,
		`{"type":"relay.invite","data":null}`,
		`{"type":"","data":{"a":[1,{"b":null}]}}`,
		`[]`, `null`, `"x"`, `{`,
	}
	for _, s := range seeds {
		f.Add([]byte(s), false)
		f.Add([]byte(s), true)
	}

	f.Fuzz(func(t *testing.T, raw []byte, fromB bool) {
		var fr Frame
		if json.Unmarshal(raw, &fr) != nil {
			return // ServeHTTP drops it too
		}
		c := ca
		if fromB {
			c = cb
		}
		r.dispatch(ctx, c, &fr)
		drain()
	})
}
