// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package relay

import (
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"
)

// R2.5 guard: the relay is blind and volatile. Its non-test sources may not
// import anything that logs, touches the disk or talks to a database, and the
// only host surface it may use is the read-only Directory interface.
func TestRelaySource_BlindAndVolatile(t *testing.T) {
	forbidden := []string{
		"log", "log/slog", "os", "io/ioutil", "io/fs", "database/sql",
		"github.com/jackc/pgx", "github.com/redis/go-redis", "github.com/go-redis/redis",
	}
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), name, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		for _, imp := range f.Imports {
			path := strings.Trim(imp.Path.Value, `"`)
			for _, bad := range forbidden {
				if path == bad || strings.HasPrefix(path, bad+"/") {
					t.Errorf("%s imports %q: the relay must not log, persist or use a database", name, path)
				}
			}
		}
	}

	src, err := os.ReadFile("relay.go")
	if err != nil {
		t.Fatal(err)
	}
	text := string(src)
	i := strings.Index(text, "type Directory interface {")
	if i < 0 {
		t.Fatal("Directory interface not found")
	}
	body := text[i : i+strings.Index(text[i:], "\n}\n")]
	for _, line := range strings.Split(body, "\n")[1:] {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "//") {
			continue
		}
		method := line[:strings.Index(line, "(")]
		switch method {
		case "UserByID", "AreMutual", "SessionActive":
		default:
			t.Errorf("Directory grew %q: the relay's host surface must stay read-only", method)
		}
	}
}
