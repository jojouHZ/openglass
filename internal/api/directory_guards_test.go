// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"encoding/base64"
	"fmt"
	"strings"
	"testing"
)

// R1.5 guards: the directory never exposes e-mail addresses, and the
// identity-key id namespace is per user (no cross-user oracle).
func TestDirectory_NoEmailLeakAndPerUserKeyIDs(t *testing.T) {
	ts, st, sender := newServer(t)
	aTok, _ := mkUser(t, ts, st, sender, "dir-a@x.io", "dira#0001")
	bTok, bID := mkUser(t, ts, st, sender, "dir-b@x.io", "dirb#0002")

	for name, path := range map[string]string{
		"search":  "/api/v1/users/search?q=dir",
		"profile": "/api/v1/users/" + bID,
	} {
		code, body := get(t, ts, path, aTok)
		if code != 200 {
			t.Fatalf("%s: %d %v", name, code, body)
		}
		if s := fmt.Sprint(body); strings.Contains(s, "email:") {
			t.Errorf("%s leaks an e-mail address: %s", name, s)
		}
	}

	keyA := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("a", 65)))
	keyB := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("b", 65)))
	put := func(tok, pub string) int {
		c, _ := putKey(t, ts, "/api/v1/users/me/identity-keys",
			fmt.Sprintf(`{"keyId":"dev-1","publicKey":%q,"label":"x"}`, pub), tok)
		return c
	}
	if c := put(aTok, keyA); c != 200 {
		t.Fatalf("A publishes: %d", c)
	}
	if c := put(bTok, keyB); c != 200 {
		t.Errorf("B may reuse the same keyId with its own key, got %d", c)
	}
	if c := put(aTok, keyB); c != 409 {
		t.Errorf("a different key under an existing id must conflict, got %d", c)
	}
}
