// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package store

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// R1.6 guards over the PostgreSQL layer sources and migrations.

// SQL text must stay constant: values travel as parameters. Concatenation is
// allowed only between SQL fragments (the msgCols constant and fragments
// built from it) and the already clamped integer in LIMIT.
func TestPGSource_NoStringBuiltSQL(t *testing.T) {
	files, _ := filepath.Glob("pg*.go")
	operand := regexp.MustCompile(`(?:\+\s*|^\s*)([A-Za-z_][A-Za-z0-9_.]*(?:\([^)]*\))?)\s*(?:\+|$)`)
	allowed := map[string]bool{"msgCols": true, "userCols": true, "reportCols": true, "base": true, "live": true, "sql": true, "strconv.Itoa(limit)": true}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, _ := os.ReadFile(f) // #nosec G304 -- glob of this package's own files
		for i, line := range strings.Split(string(b), "\n") {
			if strings.Contains(line, "fmt.Sprintf") {
				t.Errorf("%s:%d formats a string, SQL must be constant: %s", f, i+1, strings.TrimSpace(line))
			}
			for _, m := range operand.FindAllStringSubmatch(line, -1) {
				if strings.Contains(line, "`") && !allowed[m[1]] {
					t.Errorf("%s:%d concatenates %q into SQL: %s", f, i+1, m[1], strings.TrimSpace(line))
				}
			}
		}
	}
}

// Migrations are numbered 0001..N without gaps or duplicates, so a skipped or
// reordered file cannot slip in unnoticed.
func TestMigrations_Contiguous(t *testing.T) {
	files, err := filepath.Glob("migrations/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no migrations found: %v", err)
	}
	for i, f := range files {
		want := fmt.Sprintf("migrations/%04d_", i+1)
		if !strings.HasPrefix(f, want) {
			t.Errorf("migration %d is %s, want prefix %s", i+1, f, want)
		}
	}
}
