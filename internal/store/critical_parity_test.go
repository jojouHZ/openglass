// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package store_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/jojouHZ/openglass/internal/store"
)

// R7.2: the security-critical store functions that the API suite only ever
// exercised against the in-memory store (the PostgreSQL versions had no test
// at all). One body, run against both implementations.

func eachAuthStore(t *testing.T, body func(t *testing.T, s store.AuthStore)) {
	t.Helper()
	t.Run("mem", func(t *testing.T) { body(t, store.NewMem()) })
	t.Run("pg", func(t *testing.T) { body(t, pgOrSkip(t)) })
}

func uniq(prefix string) string {
	return fmt.Sprintf("%s-%x", prefix, time.Now().UnixNano()%0xffffffff)
}

func TestSessions_ActiveListedAndRevokedConsistently(t *testing.T) {
	eachAuthStore(t, func(t *testing.T, s store.AuthStore) {
		ctx := context.Background()
		a, err := s.CreateUser(ctx, uniq("sa")+"@x.io")
		if err != nil {
			t.Fatal(err)
		}
		b, _ := s.CreateUser(ctx, uniq("sb")+"@x.io")
		s1, err := s.CreateSession(ctx, a.ID, "phone", []byte(uniq("h1")))
		if err != nil {
			t.Fatal(err)
		}
		s2, _ := s.CreateSession(ctx, a.ID, "laptop", []byte(uniq("h2")))
		sb, _ := s.CreateSession(ctx, b.ID, "other", []byte(uniq("h3")))

		for _, id := range []string{s1.ID, s2.ID, sb.ID} {
			if ok, err := s.SessionActive(ctx, id); err != nil || !ok {
				t.Fatalf("session %s must be active: %v %v", id, ok, err)
			}
		}
		if ok, _ := s.SessionActive(ctx, "00000000-0000-4000-8000-000000000000"); ok {
			t.Fatal("an unknown session must not be active")
		}

		list, err := s.ListSessions(ctx, a.ID, s1.ID)
		if err != nil || len(list) != 2 {
			t.Fatalf("A must see exactly their two sessions, got %d (%v)", len(list), err)
		}
		for _, x := range list {
			if x.UserID != a.ID {
				t.Fatalf("a foreign session leaked into the list: %+v", x)
			}
		}

		if err := s.RevokeSession(ctx, s1.ID); err != nil {
			t.Fatal(err)
		}
		if ok, _ := s.SessionActive(ctx, s1.ID); ok {
			t.Error("a revoked session must stop being active at once")
		}
		if ok, _ := s.SessionActive(ctx, s2.ID); !ok {
			t.Error("revoking one session must not touch another of the same user")
		}
		if list, _ := s.ListSessions(ctx, a.ID, s2.ID); len(list) != 1 || list[0].ID != s2.ID {
			t.Errorf("the revoked session must leave the list, got %+v", list)
		}
	})
}

func TestInvites_UsesAreCountedAndExhaustionIsRefused(t *testing.T) {
	eachAuthStore(t, func(t *testing.T, s store.AuthStore) {
		ctx := context.Background()
		admin, ok := s.(interface {
			CreateInvite(ctx context.Context, code string, uses int, expires *time.Time) error
		})
		if !ok {
			t.Skip("store has no CreateInvite")
		}
		code := uniq("INV")
		soon := time.Now().Add(24 * time.Hour)
		if err := admin.CreateInvite(ctx, code, 2, &soon); err != nil {
			t.Fatal(err)
		}
		if err := admin.CreateInvite(ctx, code, 2, &soon); err != store.ErrConflict {
			t.Errorf("a duplicate code must conflict, got %v", err)
		}
		if ok, _ := s.InviteValid(ctx, code); !ok {
			t.Fatal("a fresh invite must be valid")
		}
		for i := 0; i < 2; i++ {
			if err := s.ConsumeInvite(ctx, code); err != nil {
				t.Fatalf("use %d: %v", i+1, err)
			}
		}
		if err := s.ConsumeInvite(ctx, code); err != store.ErrConsumed {
			t.Errorf("a third use of a two-use invite must be refused, got %v", err)
		}
		if err := s.ConsumeInvite(ctx, uniq("NOPE")); err != store.ErrConsumed {
			t.Errorf("an unknown code must be refused, got %v", err)
		}
		if ok, _ := s.InviteValid(ctx, code); ok {
			t.Error("an exhausted invite must not be valid")
		}
		past := time.Now().Add(-time.Hour)
		old := uniq("OLD")
		if err := admin.CreateInvite(ctx, old, 5, &past); err != nil {
			t.Fatal(err)
		}
		if ok, _ := s.InviteValid(ctx, old); ok {
			t.Error("an expired invite must not be valid")
		}
	})
}

func TestProfile_UpdateAndSearchAgree(t *testing.T) {
	eachAuthStore(t, func(t *testing.T, s store.AuthStore) {
		ctx := context.Background()
		tag := uniq("zq") + "#0001"
		u, err := s.CreateUser(ctx, uniq("pu")+"@x.io")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.CompleteProfile(ctx, u.ID, "Before", tag); err != nil {
			t.Fatal(err)
		}
		after := "After Name"
		got, err := s.UpdateProfile(ctx, u.ID, &after, nil)
		if err != nil || got.DisplayName != after || got.Tag != tag {
			t.Fatalf("rename: %+v %v", got, err)
		}
		found, err := s.SearchUsers(ctx, tag[:8], 20)
		if err != nil || len(found) != 1 || found[0].ID != u.ID {
			t.Fatalf("search by tag prefix must find exactly the user, got %d (%v)", len(found), err)
		}
		if len(found) == 1 && found[0].DisplayName != after {
			t.Error("search must show the updated name")
		}
	})
}
