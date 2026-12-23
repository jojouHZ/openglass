// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package ci

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// R7.5: the real-browser suite is the only place the whole stack (PWA, API,
// WebSocket, relay) runs together. These guards pin which user flows it covers,
// so a flow cannot disappear unnoticed, and record the flows it does not cover.

func e2eTitles(t *testing.T) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join("..", "..", "apps", "pwa", "e2e", "*.spec.js"))
	if err != nil || len(files) < 8 {
		t.Fatalf("found %d E2E specs (%v)", len(files), err)
	}
	titleRe := regexp.MustCompile(`(?m)^\s*test\(\s*"([^"]+)"`)
	var titles []string
	for _, f := range files {
		b, err := os.ReadFile(f) // #nosec G304 -- fixed repository paths
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range titleRe.FindAllStringSubmatch(string(b), -1) {
			titles = append(titles, strings.ToLower(m[1]))
		}
	}
	return titles
}

func covered(titles []string, pattern string) bool {
	re := regexp.MustCompile(pattern)
	for _, s := range titles {
		if re.MatchString(s) {
			return true
		}
	}
	return false
}

func TestE2E_TheManualTestFlowsStayCovered(t *testing.T) {
	titles := e2eTitles(t)
	if len(titles) < 20 {
		t.Fatalf("expected at least 20 E2E tests, found %d", len(titles))
	}
	flows := map[string]string{
		"T2 contact request needs consent":           `contact request: nothing happens until the target accepts`,
		"T2 removal leaves an archive":               `contact removal: both sides keep an archive`,
		"T3 public chat live delivery":               `public chat: send text`,
		"T3 reply, edit, delete, attachment, search": `reply, edit, delete, attachment, search`,
		"T4 group invitation and management":         `group invitation: invisible until accepted`,
		"T4 group create and owner management":       `group: create, invitations, accept`,
		"T5 device ritual":                           `device-pair ritual survives reload`,
		"T5 revoked key shows key changed":           `revoked device key turns the contact's shield`,
		"T6 private session end to end":              `private invite -> sas verify -> view-once -> burn`,
		"T6 trust survives a tab close":              `tab close stops the session but preserves trust`,
		"T7 busy invite":                             `busy invite is declined`,
		"T6 unverified peer is explained":            `invite from a peer this device has not verified`,
		"T9 report a user":                           `report a user`,
		"T10 dark mode":                              `dark mode`,
		"T11 touch targets and field sizes":          `touch targets`,
	}
	for name, pattern := range flows {
		if !covered(titles, pattern) {
			t.Errorf("the E2E suite lost the flow %q (/%s/)", name, pattern)
		}
	}
}

// F-R7.16: every spec seeds the session straight into localStorage, so the real
// sign-in (invite code, e-mail, one-time code, profile) never runs in a browser.
func TestE2E_RealSignInIsCovered(t *testing.T) {
	t.Skip("F-R7.16: no E2E drives the login screens (specs seed og.session); enable with the fix slice")
	if !covered(e2eTitles(t), `sign[- ]?in|log[- ]?in|onboarding|otp`) {
		t.Error("no E2E test signs in through the invite / OTP / profile screens")
	}
}

// F-R7.17: settings, device sessions and logout (and what a revoked session
// does to a live socket) have no browser-level test.
func TestE2E_SessionsAndLogoutAreCovered(t *testing.T) {
	t.Skip("F-R7.17: no E2E covers sessions, revoke, logout or a forced sign-out; enable with the fix slice")
	if !covered(e2eTitles(t), `log[- ]?out|revoke[d]? (session|device)|sessions`) {
		t.Error("no E2E test covers logout or session revocation from the settings screens")
	}
}
