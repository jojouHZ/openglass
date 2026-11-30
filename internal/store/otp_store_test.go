// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package store_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/jojouHZ/openglass/internal/store"
)

// Login challenges behave the same in memory and in Postgres: several active
// codes per address, attempts counted per challenge, expired ones invisible.
func otpChallengeContract(t *testing.T, st store.Store) {
	ctx := context.Background()
	email := fmt.Sprintf("otp%x@x.io", time.Now().UnixNano()%0xffffff)
	mk := func(id, requester string, ttl time.Duration) *store.OtpRecord {
		return &store.OtpRecord{
			ID: id + email, Requester: requester, Email: email, CodeHash: "h",
			AttemptsLeft: 2, ExpiresAt: time.Now().Add(ttl), NextResendAt: time.Now().Add(time.Minute),
		}
	}
	for _, rec := range []*store.OtpRecord{mk("a", "r1", time.Hour), mk("b", "r2", 2*time.Hour), mk("old", "r3", -time.Second)} {
		if err := st.SaveOtp(ctx, rec); err != nil {
			t.Fatal(err)
		}
	}

	active, err := st.ActiveOtpsForEmail(ctx, email)
	if err != nil || len(active) != 2 || active[0].ID != "a"+email || active[1].ID != "b"+email {
		t.Fatalf("want a then b active (expired one gone), got %v err=%v", active, err)
	}

	if left, err := st.DecrementOtpAttempts(ctx, "a"+email); err != nil || left != 1 {
		t.Fatalf("a: left=%d err=%v", left, err)
	}
	b, err := st.OtpByID(ctx, "b"+email)
	if err != nil || b.AttemptsLeft != 2 || b.Requester != "r2" {
		t.Fatalf("b must be untouched by a's attempts: %+v err=%v", b, err)
	}

	if err := st.DeleteOtp(ctx, "a"+email); err != nil {
		t.Fatal(err)
	}
	if _, err := st.OtpByID(ctx, "a"+email); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("deleted challenge must be gone, got %v", err)
	}
	if err := st.DeleteOtpsForEmail(ctx, email); err != nil {
		t.Fatal(err)
	}
	if rest, _ := st.ActiveOtpsForEmail(ctx, email); len(rest) != 0 {
		t.Fatalf("sign-in must consume every code of the address, left %v", rest)
	}
}

func TestMem_OtpChallenges(t *testing.T) { otpChallengeContract(t, store.NewMem()) }
func TestPG_OtpChallenges(t *testing.T)  { otpChallengeContract(t, pgOrSkip(t)) }
