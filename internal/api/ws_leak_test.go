// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"runtime"
	"sync"
	"testing"
	"time"
)

// R2.2 guard: connection churn on the public hub must not leave goroutines
// behind (reader, writer and presence/typing helpers all end with the socket).
func TestWS_ConnectionChurnLeavesNoGoroutines(t *testing.T) {
	ts, _, _, aTok, _, _, _, _ := setupWSChat(t)
	// warm up lazily started runtime and HTTP goroutines first
	c, _ := wsConnect(t, ts, aTok, 0)
	_ = c.Close()
	time.Sleep(300 * time.Millisecond)
	base := runtime.NumGoroutine()

	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 6; j++ {
				if c, _ := wsConnect(t, ts, aTok, 0); c != nil {
					_ = c.Close()
				}
			}
		}()
	}
	wg.Wait()

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if runtime.NumGoroutine() <= base+4 {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("goroutines after 30 connect/close cycles: %d, baseline %d", runtime.NumGoroutine(), base)
}
