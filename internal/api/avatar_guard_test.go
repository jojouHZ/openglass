// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"fmt"
	"testing"
)

// F-R4.23: the profile accepts any string as avatarUrl and shows it to every
// contact. A script scheme, a plain-http address or a megabyte of data must be
// refused by the server, not left to each client's CSP.
func TestProfile_AvatarURLIsValidated(t *testing.T) {
	t.Skip("F-R4.23: avatarUrl is stored unvalidated; enable with the fix slice")
	ts, st, sender := newServer(t)
	tok, _ := mkUser(t, ts, st, sender, "av@x.io", "av#0001")
	for _, bad := range []string{
		"javascript:alert(1)",
		"http://tracker.example/pixel.gif",
		"data:text/html;base64,PHNjcmlwdD4=",
		"https://example.com/" + fmt.Sprintf("%02000d", 0),
	} {
		body := fmt.Sprintf(`{"avatarUrl":%q}`, bad)
		if c := rawCall(t, ts, "PATCH", "/users/me", body, tok); c != 400 {
			t.Errorf("avatarUrl %.40q: got %d, want 400", bad, c)
		}
	}
}
