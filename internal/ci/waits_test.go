// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package ci

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// R7.3 ratchet: fixed sleeps in tests are the main source of tests that pass
// on a quiet machine and fail under load. The counts below are today's; they
// may go down, never up. Wait for a state (a channel, a poll with a deadline,
// Playwright's expect/waitFor) instead of for a duration.
const (
	maxGoSleeps         = 14
	maxE2EFixedTimeouts = 4
)

func countIn(t *testing.T, fileFilter func(string) bool, re *regexp.Regexp) (n int, where []string) {
	t.Helper()
	for _, f := range suiteFiles(t) {
		if !fileFilter(f) {
			continue
		}
		b, err := os.ReadFile(f) // #nosec G304 -- walked repository paths
		if err != nil {
			t.Fatal(err)
		}
		if c := len(re.FindAll(b, -1)); c > 0 {
			n += c
			where = append(where, f)
		}
	}
	return n, where
}

func TestTests_FixedSleepsDoNotGrow(t *testing.T) {
	n, where := countIn(t, func(f string) bool { return strings.HasSuffix(f, "_test.go") }, regexp.MustCompile(`time\.Sleep\(`))
	if n > maxGoSleeps {
		t.Errorf("Go tests contain %d time.Sleep calls (limit %d): wait for a condition instead\n%s", n, maxGoSleeps, strings.Join(where, "\n"))
	}
	e, where := countIn(t, func(f string) bool { return strings.HasSuffix(f, ".spec.js") || strings.HasSuffix(f, ".spec.ts") }, regexp.MustCompile(`waitForTimeout\(`))
	if e > maxE2EFixedTimeouts {
		t.Errorf("E2E specs contain %d waitForTimeout calls (limit %d): wait for UI state instead\n%s", e, maxE2EFixedTimeouts, strings.Join(where, "\n"))
	}
}
