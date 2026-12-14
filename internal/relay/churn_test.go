// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package relay

import (
	"fmt"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// R2.1/R2.2 guard: many established private sessions are torn down
// concurrently by burn, device revocation and plain disconnects. Under -race
// this must neither race nor leave sessions, connection entries or
// goroutines behind.
func TestRelay_ConcurrentTeardownLeavesNothingBehind(t *testing.T) {
	ts, st, rl := newTestRelay(t)
	base := runtime.NumGoroutine()

	const pairs = 12
	type pair struct {
		a, b   *websocket.Conn
		sa, sb string
	}
	var ps []pair
	for i := 0; i < pairs; i++ {
		ua := mkUser(t, st, fmt.Sprintf("ca%d@x", i))
		ub := mkUser(t, st, fmt.Sprintf("cb%d@x", i))
		befriend(t, st, ua, ub)
		sa, sb := fmt.Sprintf("sa%d", i), fmt.Sprintf("sb%d", i)
		ca, cb := connect(t, ts, ua.ID, sa), connect(t, ts, ub.ID, sb)
		sid := invite(t, ca, cb, ub.ID, nil)
		establish(t, ca, cb, sid)
		ps = append(ps, pair{ca, cb, sa, sb})
	}
	if rl.SessionCount() != pairs {
		t.Fatalf("setup: want %d sessions, got %d", pairs, rl.SessionCount())
	}

	var wg sync.WaitGroup
	for i, p := range ps {
		wg.Add(1)
		go func() {
			defer wg.Done()
			switch i % 3 {
			case 0: // revoke one device while the other end disconnects
				go rl.RevokeSessionConns(p.sa)
				_ = p.b.Close()
			case 1: // both ends vanish at once
				_ = p.a.Close()
				_ = p.b.Close()
			default: // revoke both devices
				rl.RevokeSessionConns(p.sa)
				rl.RevokeSessionConns(p.sb)
			}
		}()
	}
	wg.Wait()
	for _, p := range ps {
		_ = p.a.Close()
		_ = p.b.Close()
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		rl.mu.Lock()
		left := len(rl.sessions) + len(rl.conns)
		rl.mu.Unlock()
		if left == 0 && runtime.NumGoroutine() <= base+4 {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	rl.mu.Lock()
	defer rl.mu.Unlock()
	t.Fatalf("left behind: %d sessions, %d users with conns, goroutines %d (baseline %d)",
		len(rl.sessions), len(rl.conns), runtime.NumGoroutine(), base)
}
