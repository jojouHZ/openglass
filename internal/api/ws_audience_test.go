// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// pump reads a socket in the background (a gorilla read error is final, so
// polling with deadlines is not an option) and exposes the frames.
func pump(c *websocket.Conn) <-chan wsFrame {
	ch := make(chan wsFrame, 256)
	go func() {
		defer close(ch)
		for {
			var f wsFrame
			if c.ReadJSON(&f) != nil {
				return
			}
			ch <- f
		}
	}()
	return ch
}

// quiet drains frames until the channel has been silent for gap.
func quiet(ch <-chan wsFrame, gap time.Duration) {
	for {
		select {
		case <-ch:
		case <-time.After(gap):
			return
		}
	}
}

// sawMessageNew reports whether a message.new arrives within wait.
func sawMessageNew(ch <-chan wsFrame, wait time.Duration) bool {
	end := time.After(wait)
	for {
		select {
		case f, ok := <-ch:
			if !ok {
				return false
			}
			if f.Type == "message.new" {
				return true
			}
		case <-end:
			return false
		}
	}
}

// R2.6 guard: live group events reach current members only. A member who was
// removed, and an invitee who has not accepted, get nothing; the control user
// (still a member) proves the event was really emitted.
func TestWS_GroupEventsReachOnlyCurrentMembers(t *testing.T) {
	ts, st, sender, _ := newServerWS(t)
	aTok, aID := mkUser(t, ts, st, sender, "ga@x.io", "ga#0001")
	bTok, bID := mkUser(t, ts, st, sender, "gb@x.io", "gb#0002")
	cTok, cID := mkUser(t, ts, st, sender, "gc@x.io", "gc#0003")
	dTok, dID := mkUser(t, ts, st, sender, "gd@x.io", "gd#0004")
	for _, p := range []struct {
		tok, id string
	}{{bTok, bID}, {cTok, cID}, {dTok, dID}} {
		befriend(t, ts, aTok, p.tok, aID, p.id)
	}
	grp := mkGroup(t, ts, aTok, "crew", bID, cID, dID)
	acceptInvite(t, ts, grp, bTok)
	acceptInvite(t, ts, grp, cTok)
	// D is invited but never accepts

	bc, _ := wsConnect(t, ts, bTok, 0)
	defer func() { _ = bc.Close() }()
	cc, _ := wsConnect(t, ts, cTok, 0)
	defer func() { _ = cc.Close() }()
	dc, _ := wsConnect(t, ts, dTok, 0)
	defer func() { _ = dc.Close() }()

	if c := rawCall(t, ts, "DELETE", "/groups/"+grp+"/members/"+bID, "", aTok); c != 204 {
		t.Fatalf("remove member: %d", c)
	}
	pb, pc, pd := pump(bc), pump(cc), pump(dc)
	for _, ch := range []<-chan wsFrame{pb, pc, pd} {
		quiet(ch, 400*time.Millisecond)
	}

	if c, b := send(t, ts, grp, aTok, "after the removal"); c != 201 {
		t.Fatalf("send: %d %v", c, b)
	}
	if !sawMessageNew(pc, 2*time.Second) {
		t.Fatal("control: a current member must receive message.new")
	}
	if sawMessageNew(pb, 700*time.Millisecond) {
		t.Error("a removed member received message.new")
	}
	if sawMessageNew(pd, 300*time.Millisecond) {
		t.Error("an invitee who has not accepted received message.new")
	}
}
