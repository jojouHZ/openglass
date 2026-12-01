// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package store_test

import (
	"context"
	"encoding/base64"
	"fmt"
	"testing"
	"time"

	"github.com/jojouHZ/openglass/internal/store"
)

// Device-key lifecycle (BUG-9) behaves the same in memory and in Postgres:
// a key follows its session, idle keys age out, revoked rows are purged.
func identityKeyLifecycleContract(t *testing.T, st store.Store) {
	ctx := context.Background()
	email := fmt.Sprintf("idk%x@x.io", time.Now().UnixNano()%0xffffff)
	u, err := st.CreateUser(ctx, email)
	if err != nil {
		t.Fatal(err)
	}
	pub := func(n byte) string {
		raw := make([]byte, 65)
		raw[0] = n
		return base64.StdEncoding.EncodeToString(raw)
	}
	newSession := func() string {
		s, err := st.CreateSession(ctx, u.ID, "device", []byte{0})
		if err != nil {
			t.Fatal(err)
		}
		return s.ID
	}
	active := func() map[string]bool {
		keys, err := st.ListIdentityKeys(ctx, u.ID)
		if err != nil {
			t.Fatal(err)
		}
		m := map[string]bool{}
		for _, k := range keys {
			m[k.KeyID] = true
		}
		return m
	}

	s1, s2 := newSession(), newSession()
	if _, err := st.PutIdentityKey(ctx, u.ID, s1, "a", pub(1), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutIdentityKey(ctx, u.ID, s2, "b", pub(2), ""); err != nil {
		t.Fatal(err)
	}

	// a key follows its session
	if err := st.RevokeSession(ctx, s1); err != nil {
		t.Fatal(err)
	}
	if got := active(); got["a"] || !got["b"] {
		t.Fatalf("revoking s1 must revoke only key a, active=%v", got)
	}

	// republishing the same key from a new session revives and rebinds it
	s3 := newSession()
	if _, err := st.PutIdentityKey(ctx, u.ID, s3, "a", pub(1), ""); err != nil {
		t.Fatal(err)
	}
	if got := active(); !got["a"] || !got["b"] {
		t.Fatalf("republish must revive key a, active=%v", got)
	}

	// idle keys age out; fresh ones stay
	time.Sleep(20 * time.Millisecond)
	if _, err := st.PutIdentityKey(ctx, u.ID, s3, "a", pub(1), ""); err != nil {
		t.Fatal(err)
	}
	revoked, _, err := st.GCIdentityKeys(ctx, 10*time.Millisecond, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if got := active(); revoked < 1 || got["b"] || !got["a"] {
		t.Fatalf("GC must revoke idle key b and keep fresh key a, revoked=%d active=%v", revoked, got)
	}

	// revoked rows disappear after the retention window
	time.Sleep(20 * time.Millisecond)
	if _, deleted, err := st.GCIdentityKeys(ctx, 24*time.Hour, 10*time.Millisecond); err != nil || deleted < 1 {
		t.Fatalf("GC must purge long-revoked rows, deleted=%d err=%v", deleted, err)
	}
}

func TestMem_IdentityKeyLifecycle(t *testing.T) { identityKeyLifecycleContract(t, store.NewMem()) }
func TestPG_IdentityKeyLifecycle(t *testing.T)  { identityKeyLifecycleContract(t, pgOrSkip(t)) }
