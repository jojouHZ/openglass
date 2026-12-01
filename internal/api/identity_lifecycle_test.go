// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"encoding/base64"
	"fmt"
	"testing"
	"time"

	"github.com/jojouHZ/openglass/internal/auth"
	"github.com/jojouHZ/openglass/internal/store"
)

// BUG-9: a device identity key lives exactly as long as the session that
// published it. Signing out or revoking the session used to leave the key
// active, so contacts kept showing "device verified" for a device that was
// gone.

func keyFor(n int) string {
	raw := make([]byte, 65)
	raw[0] = byte(n & 0xff)
	raw[1] = byte((n >> 8) & 0xff)
	return base64.StdEncoding.EncodeToString(raw)
}

// extraSession opens another session for the user (a second device) and
// returns its access token and session id.
func extraSession(t *testing.T, st *store.Mem, userID string) (token, sessionID string) {
	t.Helper()
	sess, err := st.CreateSession(t.Context(), userID, "second device", []byte{0})
	if err != nil {
		t.Fatal(err)
	}
	pair, err := auth.NewTokens([]byte("test-secret"), 15*time.Minute, time.Hour).NewPair(userID, sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	return pair.AccessToken, sess.ID
}

func activeKeyIDs(t *testing.T, tsURL func() (int, map[string]any)) []string {
	t.Helper()
	c, b := tsURL()
	if c != 200 {
		t.Fatalf("list keys: %d %v", c, b)
	}
	ids := []string{}
	for _, k := range b["keys"].([]any) {
		ids = append(ids, k.(map[string]any)["keyId"].(string))
	}
	return ids
}

func TestIdentityKeys_SignOutRevokesTheSessionsKey(t *testing.T) {
	ts, _, _, aTok, aID, bTok, bID := setupTwoUsers(t)
	befriend(t, ts, aTok, bTok, aID, bID)
	if c, b := putKey(t, ts, "/api/v1/users/me/identity-keys",
		fmt.Sprintf(`{"keyId":"alice-phone","publicKey":%q}`, keyFor(1)), aTok); c != 200 {
		t.Fatalf("publish: %d %v", c, b)
	}
	list := func() (int, map[string]any) { return get(t, ts, "/api/v1/users/"+aID+"/identity-keys", bTok) }
	if ids := activeKeyIDs(t, list); len(ids) != 1 {
		t.Fatalf("Bob should see Alice's key before she signs out, got %v", ids)
	}
	if c, _ := post(t, ts, "/api/v1/auth/logout", `{}`, aTok); c != 204 && c != 200 {
		t.Fatalf("logout: %d", c)
	}
	if ids := activeKeyIDs(t, list); len(ids) != 0 {
		t.Fatalf("a signed-out device must not stay in the directory, got %v", ids)
	}
}

func TestIdentityKeys_RevokingASessionRevokesOnlyItsKey(t *testing.T) {
	ts, st, _, aTok, aID, bTok, bID := setupTwoUsers(t)
	befriend(t, ts, aTok, bTok, aID, bID)
	tok2, sess2 := extraSession(t, st, aID)
	if c, _ := putKey(t, ts, "/api/v1/users/me/identity-keys",
		fmt.Sprintf(`{"keyId":"phone","publicKey":%q}`, keyFor(1)), aTok); c != 200 {
		t.Fatal("publish phone")
	}
	if c, _ := putKey(t, ts, "/api/v1/users/me/identity-keys",
		fmt.Sprintf(`{"keyId":"laptop","publicKey":%q}`, keyFor(2)), tok2); c != 200 {
		t.Fatal("publish laptop")
	}
	list := func() (int, map[string]any) { return get(t, ts, "/api/v1/users/"+aID+"/identity-keys", bTok) }
	if ids := activeKeyIDs(t, list); len(ids) != 2 {
		t.Fatalf("both devices published, got %v", ids)
	}
	if c := del(t, ts, "/api/v1/auth/sessions/"+sess2, aTok); c != 204 {
		t.Fatalf("revoke session: %d", c)
	}
	if ids := activeKeyIDs(t, list); len(ids) != 1 || ids[0] != "phone" {
		t.Fatalf("only the revoked session's key goes, got %v", ids)
	}
}

func TestIdentityKeys_AtMostFiveActivePerUser(t *testing.T) {
	ts, st, _, aTok, aID, _, _ := setupTwoUsers(t)
	for i := 1; i <= 7; i++ {
		tok := aTok
		if i > 1 {
			tok, _ = extraSession(t, st, aID)
		}
		if c, _ := putKey(t, ts, "/api/v1/users/me/identity-keys",
			fmt.Sprintf(`{"keyId":"k%d","publicKey":%q}`, i, keyFor(i)), tok); c != 200 {
			t.Fatalf("publish k%d", i)
		}
		time.Sleep(2 * time.Millisecond)
	}
	ids := activeKeyIDs(t, func() (int, map[string]any) { return get(t, ts, "/api/v1/users/me/identity-keys", aTok) })
	if len(ids) != 5 || ids[0] != "k3" || ids[4] != "k7" {
		t.Fatalf("the five newest keys stay, got %v", ids)
	}
}
