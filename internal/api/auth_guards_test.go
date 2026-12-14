// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// R1.2 guards: what the token and session layer must keep refusing.

func signed(t *testing.T, method jwt.SigningMethod, key any, claims jwt.MapClaims) string {
	t.Helper()
	s, err := jwt.NewWithClaims(method, claims).SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestAuth_ForgedAndExpiredTokensAreRefused(t *testing.T) {
	ts, st, sender := newServer(t)
	_, uid := mkUser(t, ts, st, sender, "tok@x.io", "tok#0001")
	sessions, _ := st.ListSessions(t.Context(), uid, "")
	if len(sessions) == 0 {
		t.Fatal("no session for the user")
	}
	sid := sessions[0].ID
	now := time.Now()
	good := jwt.MapClaims{"sub": uid, "sid": sid, "iat": now.Unix(), "exp": now.Add(time.Hour).Unix()}
	expired := jwt.MapClaims{"sub": uid, "sid": sid, "iat": now.Add(-2 * time.Hour).Unix(), "exp": now.Add(-time.Hour).Unix()}
	cases := map[string]string{
		"wrong secret":       signed(t, jwt.SigningMethodHS256, []byte("another-secret"), good),
		"alg none":           signed(t, jwt.SigningMethodNone, jwt.UnsafeAllowNoneSignatureType, good),
		"other HMAC (HS512)": signed(t, jwt.SigningMethodHS512, []byte("test-secret"), good),
		"expired":            signed(t, jwt.SigningMethodHS256, []byte("test-secret"), expired),
		"unknown session":    signed(t, jwt.SigningMethodHS256, []byte("test-secret"), jwt.MapClaims{"sub": uid, "sid": "00000000-0000-4000-8000-000000000000", "exp": now.Add(time.Hour).Unix()}),
		"no session claim":   signed(t, jwt.SigningMethodHS256, []byte("test-secret"), jwt.MapClaims{"sub": uid, "exp": now.Add(time.Hour).Unix()}),
	}
	// sanity: the well-formed one is accepted, so the refusals above mean something
	if c := rawCall(t, ts, "GET", "/users/me", "", signed(t, jwt.SigningMethodHS256, []byte("test-secret"), good)); c != 200 {
		t.Fatalf("a valid token must work, got %d", c)
	}
	for name, tok := range cases {
		if c := rawCall(t, ts, "GET", "/users/me", "", tok); c != 401 {
			t.Errorf("%s: got %d, want 401", name, c)
		}
	}
}

func TestAuth_RefreshRotatesAndDeadTokensStayDead(t *testing.T) {
	ts, st, sender := newServer(t)
	st.SeedInvite("INV-rot")
	if c, b := post(t, ts, "/api/v1/auth/otp/request", `{"email":"rot@x.io","inviteCode":"INV-rot"}`, ""); c != 202 {
		t.Fatalf("request: %d %v", c, b)
	}
	c, v := post(t, ts, "/api/v1/auth/otp/verify",
		fmt.Sprintf(`{"email":"rot@x.io","code":%q,"deviceName":"t"}`, sender.Codes["rot@x.io"]), "")
	if c != 200 {
		t.Fatalf("verify: %d %v", c, v)
	}
	access, refresh1 := v["accessToken"].(string), v["refreshToken"].(string)

	c, r2 := post(t, ts, "/api/v1/auth/refresh", fmt.Sprintf(`{"refreshToken":%q}`, refresh1), "")
	if c != 200 {
		t.Fatalf("refresh: %d %v", c, r2)
	}
	refresh2, access2 := r2["refreshToken"].(string), r2["accessToken"].(string)
	if refresh2 == refresh1 {
		t.Fatal("refresh must rotate")
	}
	if c, _ := post(t, ts, "/api/v1/auth/refresh", fmt.Sprintf(`{"refreshToken":%q}`, refresh1), ""); c != 401 {
		t.Fatalf("the rotated token must not work again, got %d", c)
	}
	if c, _ := post(t, ts, "/api/v1/auth/refresh", `{"refreshToken":"garbage"}`, ""); c != 401 {
		t.Fatalf("unknown token: got %d, want 401", c)
	}
	// logout kills the session: access and refresh both die
	if c, _ := post(t, ts, "/api/v1/auth/logout", `{}`, access2); c != 204 && c != 200 {
		t.Fatalf("logout: %d", c)
	}
	if c := rawCall(t, ts, "GET", "/users/me", "", access2); c != 401 {
		t.Errorf("access after logout: got %d, want 401", c)
	}
	if c := rawCall(t, ts, "GET", "/users/me", "", access); c != 401 {
		t.Errorf("first access token after logout: got %d, want 401", c)
	}
	if c, _ := post(t, ts, "/api/v1/auth/refresh", fmt.Sprintf(`{"refreshToken":%q}`, refresh2), ""); c != 401 {
		t.Errorf("refresh after logout: got %d, want 401", c)
	}
}

func TestAuth_ForeignSessionCannotBeRevoked(t *testing.T) {
	ts, st, sender := newServer(t)
	aTok, _ := mkUser(t, ts, st, sender, "sa@x.io", "sa#0001")
	bTok, _ := mkUser(t, ts, st, sender, "sb@x.io", "sb#0002")
	code, b := get(t, ts, "/api/v1/auth/sessions", bTok)
	list, _ := b["sessions"].([]any)
	if code != 200 || len(list) == 0 {
		t.Fatalf("B must have a session to target: %d %v", code, b)
	}
	bSess := list[0].(map[string]any)["id"].(string)
	if c := rawCall(t, ts, "DELETE", "/auth/sessions/"+bSess, "", aTok); c != 404 {
		t.Fatalf("revoking another user's session: got %d, want 404", c)
	}
	if c := rawCall(t, ts, "GET", "/users/me", "", bTok); c != 200 {
		t.Fatalf("B's session must be untouched, got %d", c)
	}
}
