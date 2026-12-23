// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package ci

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// R7.1 guards over the test suites themselves. A skipped test is a promise:
// it must say which known finding it waits for (F-...), or which part of the
// environment it needs. Nothing else may be skipped, and nothing may be
// focused with .only (a stray .only silently turns a suite into one test).

var (
	skipRe     = regexp.MustCompile(`\bt\.Skip(?:f|Now)?\(|\b(?:it|test|describe)\.(?:skip|todo|fixme)\(|\b(?:xit|xdescribe|xtest)\(`)
	focusRe    = regexp.MustCompile(`\b(?:it|test|describe)\.only\(|\b(?:fit|fdescribe)\(`)
	findingRe  = regexp.MustCompile(`\bF-(?:R\d+\.)?\d+(?:\.\d+)?\b`)
	envSkipRe  = regexp.MustCompile(`OPENGLASS_TEST_|non-root|collided|postgres unavailable`)
	suiteRoots = []string{"internal", "cmd", "packages/core/src", "apps/pwa/src", "apps/pwa/e2e"}
	suiteFile  = regexp.MustCompile(`(_test\.go|\.test\.(ts|mjs|js)|\.spec\.(ts|js))$`)
)

func suiteFiles(t *testing.T) []string {
	t.Helper()
	var out []string
	for _, root := range suiteRoots {
		base := filepath.Join("..", "..", filepath.FromSlash(root))
		if _, err := os.Stat(base); err != nil {
			continue
		}
		_ = filepath.WalkDir(base, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() && (d.Name() == "node_modules" || d.Name() == "dist") {
				return filepath.SkipDir
			}
			if !d.IsDir() && suiteFile.MatchString(p) && filepath.Base(p) != "skips_test.go" {
				out = append(out, p)
			}
			return nil
		})
	}
	if len(out) < 50 {
		t.Fatalf("found only %d test files; the guard needs the repository layout", len(out))
	}
	return out
}

func TestSuites_EverySkipNamesItsFindingOrItsEnvironment(t *testing.T) {
	for _, f := range suiteFiles(t) {
		b, err := os.ReadFile(f) // #nosec G304 -- walked repository paths
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(string(b), "\n")
		for i, line := range lines {
			if !skipRe.MatchString(line) {
				continue
			}
			ctx := strings.Join(lines[i:min(i+3, len(lines))], " ")
			if !findingRe.MatchString(ctx) && !envSkipRe.MatchString(ctx) {
				t.Errorf("%s:%d skips without naming a finding (F-...) or an environment need: %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
}

func TestSuites_NothingIsFocused(t *testing.T) {
	for _, f := range suiteFiles(t) {
		b, err := os.ReadFile(f) // #nosec G304 -- walked repository paths
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(b), "\n") {
			if focusRe.MatchString(line) {
				t.Errorf("%s:%d focuses a test (.only/fit/fdescribe): %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
}
