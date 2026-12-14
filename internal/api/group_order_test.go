// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import "testing"

// R1.3 / N1: body validation runs before the access check on group mutations.
// That is only acceptable while it cannot tell an existing group from a missing
// one: a malformed body must answer the same for both.
func TestGroups_MalformedBodyDoesNotRevealGroupExistence(t *testing.T) {
	ts, st, sender := newServer(t)
	aTok, aID := mkUser(t, ts, st, sender, "n1a@x.io", "n1a#0001")
	bTok, bID := mkUser(t, ts, st, sender, "n1b@x.io", "n1b#0002")
	cTok, _ := mkUser(t, ts, st, sender, "n1c@x.io", "n1c#0003")
	befriend(t, ts, aTok, bTok, aID, bID)
	real := mkGroup(t, ts, aTok, "crew", bID)
	missing := "00000000-0000-4000-8000-000000000000"

	for _, c := range []struct{ method, suffix string }{
		{"PATCH", ""}, {"POST", "/members"}, {"POST", "/ownership"},
	} {
		got := map[string]int{
			"real":    rawCall(t, ts, c.method, "/groups/"+real+c.suffix, `{}`, cTok),
			"missing": rawCall(t, ts, c.method, "/groups/"+missing+c.suffix, `{}`, cTok),
		}
		if got["real"] != got["missing"] {
			t.Errorf("%s %s: existing group %d vs missing group %d (existence leak)",
				c.method, c.suffix, got["real"], got["missing"])
		}
	}
}
