// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jojouHZ/openglass/internal/api"
	"github.com/jojouHZ/openglass/internal/auth"
	"github.com/jojouHZ/openglass/internal/config"
	"github.com/jojouHZ/openglass/internal/store"
)

// BUG-26: anyone who knows an address used to be able to overwrite the owner's
// pending code, burn the shared attempts counter and keep the owner out through
// the per-address cooldown. Codes are now bound to a challenge only the
// requester receives.

const victim = "victim@example.org"

func otpServer(t *testing.T) (*httptest.Server, *store.Mem, *auth.CaptureSender) {
	t.Helper()
	st := store.NewMem()
	sender := auth.NewCaptureSender()
	cfg := &config.Config{
		JWTSecret: []byte("test-secret"), AccessTokenTTL: 15 * time.Minute, RefreshTokenTTL: time.Hour,
		OtpTTL: 10 * time.Minute, OtpResendCooldown: time.Minute, OtpMaxAttempts: 5, DevMode: true,
		UploadsDir:     t.TempDir(),
		TrustedProxies: loopbackProxy(),
	}
	srv := api.New(cfg, st, sender, api.WithAuthRateLimits(generousLimits()))
	ts := httptest.NewServer(srv.Handler(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUpgradeRequired) }))
	t.Cleanup(ts.Close)
	if _, err := st.CreateUser(t.Context(), victim); err != nil {
		t.Fatal(err)
	}
	return ts, st, sender
}

// requestFrom asks for a code as a client at `ip` and returns the challenge id
// and the code the mailbox received.
func requestFrom(t *testing.T, ts *httptest.Server, sender *auth.CaptureSender, ip string) (id, code string, status int) {
	t.Helper()
	c, b, _ := postIP(t, ts, "/api/v1/auth/otp/request", fmt.Sprintf(`{"email":%q}`, victim), ip)
	if c != 202 {
		return "", "", c
	}
	id, _ = b["challengeId"].(string)
	return id, sender.Codes[victim], c
}

func verifyWith(t *testing.T, ts *httptest.Server, id, code string) (int, map[string]any) {
	t.Helper()
	return post(t, ts, "/api/v1/auth/otp/verify",
		fmt.Sprintf(`{"email":%q,"code":%q,"challengeId":%q,"deviceName":"phone"}`, victim, code, id), "")
}

func TestOtp_AttackerRequestDoesNotInvalidateOwnersCode(t *testing.T) {
	ts, _, sender := otpServer(t)
	ownerID, ownerCode, c := requestFrom(t, ts, sender, "10.0.0.1")
	if c != 202 || ownerID == "" {
		t.Fatalf("owner request: %d id=%q", c, ownerID)
	}
	// a stranger asks for a code for the same address from elsewhere
	attackerID, _, ac := requestFrom(t, ts, sender, "10.0.0.2")
	if ac != 202 || attackerID == "" || attackerID == ownerID {
		t.Fatalf("attacker must get an independent challenge, got %d id=%q", ac, attackerID)
	}
	if code, body := verifyWith(t, ts, ownerID, ownerCode); code != 200 || body["accessToken"] == nil {
		t.Fatalf("the owner's code must still work: %d %v", code, body)
	}
}

func TestOtp_AttackerCannotBurnOwnersAttempts(t *testing.T) {
	ts, _, sender := otpServer(t)
	ownerID, ownerCode, _ := requestFrom(t, ts, sender, "10.0.0.1")
	attackerID, _, _ := requestFrom(t, ts, sender, "10.0.0.2")
	for i := 0; i < 8; i++ {
		verifyWith(t, ts, attackerID, "000000")
	}
	if code, _ := verifyWith(t, ts, ownerID, ownerCode); code != 200 {
		t.Fatalf("the attacker's wrong guesses must not touch the owner's attempts, got %d", code)
	}
}

func TestOtp_AttackerCooldownDoesNotBlockTheOwner(t *testing.T) {
	ts, _, sender := otpServer(t)
	if _, _, c := requestFrom(t, ts, sender, "10.0.0.2"); c != 202 {
		t.Fatalf("attacker request: %d", c)
	}
	if _, _, c := requestFrom(t, ts, sender, "10.0.0.1"); c != 202 {
		t.Fatalf("the owner must not be put on the attacker's cooldown, got %d", c)
	}
}

func TestOtp_SameClientStillHasAResendCooldown(t *testing.T) {
	ts, _, sender := otpServer(t)
	if _, _, c := requestFrom(t, ts, sender, "10.0.0.1"); c != 202 {
		t.Fatalf("first request: %d", c)
	}
	if _, _, c := requestFrom(t, ts, sender, "10.0.0.1"); c != http.StatusTooManyRequests {
		t.Fatalf("a quick repeat from the same client must hit the cooldown, got %d", c)
	}
}

func TestOtp_VerifyNeedsAChallenge(t *testing.T) {
	ts, _, sender := otpServer(t)
	_, code, _ := requestFrom(t, ts, sender, "10.0.0.1")
	c, _ := rawPost(t, ts, "/api/v1/auth/otp/verify",
		fmt.Sprintf(`{"email":%q,"code":%q,"deviceName":"phone"}`, victim, code), "")
	if c != http.StatusBadRequest {
		t.Fatalf("verify without a challengeId must be rejected, got %d", c)
	}
}

func TestOtp_ChallengeIsBoundToItsAddress(t *testing.T) {
	ts, st, sender := otpServer(t)
	if _, err := st.CreateUser(t.Context(), "other@example.org"); err != nil {
		t.Fatal(err)
	}
	id, code, _ := requestFrom(t, ts, sender, "10.0.0.1")
	c, _ := post(t, ts, "/api/v1/auth/otp/verify",
		fmt.Sprintf(`{"email":"other@example.org","code":%q,"challengeId":%q,"deviceName":"phone"}`, code, id), "")
	if c != http.StatusForbidden {
		t.Fatalf("a challenge must not authenticate another address, got %d", c)
	}
}

func TestOtp_FloodingTheAddressDoesNotEvictTheOwnersPendingCode(t *testing.T) {
	ts, _, sender := otpServer(t)
	ownerID, ownerCode, _ := requestFrom(t, ts, sender, "10.0.0.1")
	refused := 0
	for i := 2; i <= 12; i++ {
		if _, _, c := requestFrom(t, ts, sender, fmt.Sprintf("10.0.0.%d", i)); c == http.StatusTooManyRequests {
			refused++
		}
	}
	if refused == 0 {
		t.Fatal("the number of simultaneously active codes per address must be capped")
	}
	if code, _ := verifyWith(t, ts, ownerID, ownerCode); code != 200 {
		t.Fatalf("the owner's pending code must survive a flood, got %d", code)
	}
}
