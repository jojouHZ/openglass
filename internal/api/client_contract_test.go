// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// R4.2 guard: the TypeScript clients and the Go router must describe the same
// API. Every request the clients can make has a route, and every route the
// clients do not use is listed here on purpose, so a new route or a new client
// call cannot drift apart silently.

var (
	clientCallRe  = regexp.MustCompile("(?s)method:\\s*\"([A-Z]+)\",\\s*path:\\s*[`\"]([^`\"]+)[`\"]")
	templateArgRe = regexp.MustCompile(`\$\{[^}]*\}`)
)

func clientCalls(t *testing.T) map[string]bool {
	t.Helper()
	out := map[string]bool{}
	for _, rel := range []string{
		"packages/core/src/api/http/index.ts",
		"packages/core/src/private/directory.ts",
	} {
		b, err := os.ReadFile(filepath.Join("..", "..", filepath.FromSlash(rel)))
		if err != nil {
			t.Fatal(err)
		}
		src := string(b)
		matches := clientCallRe.FindAllStringSubmatch(src, -1)
		if len(matches) != strings.Count(src, "path:") {
			t.Fatalf("%s: parsed %d calls but found %d `path:` entries; update the parser",
				rel, len(matches), strings.Count(src, "path:"))
		}
		for _, m := range matches {
			out[m[1]+" "+templateArgRe.ReplaceAllString(m[2], "{}")] = true
		}
	}
	return out
}

// routes the TypeScript clients intentionally do not call
var routesWithoutClientCall = []string{
	"GET /ws",    // realtime socket, opened by the events client
	"GET /relay", // private-layer socket, opened by the relay client
}

func TestClientCalls_MatchServerRoutes(t *testing.T) {
	server := registeredRoutes(t)
	client := clientCalls(t)

	for call := range client {
		if !server[call] {
			t.Errorf("client calls %q but the server has no such route", call)
		}
	}

	var unused []string
	for route := range server {
		if !client[route] {
			unused = append(unused, route)
		}
	}
	sort.Strings(unused)
	want := append([]string(nil), routesWithoutClientCall...)
	sort.Strings(want)
	if strings.Join(unused, "\n") != strings.Join(want, "\n") {
		t.Errorf("routes without a client call changed:\n got  %v\n want %v\n(add a client method, or list the route as intentional)", unused, want)
	}
}

// The generated TypeScript types are only as good as their last regeneration.
// Parse the `paths` block of schema.gen.ts and require the same method+path set
// as the OpenAPI document, so an edited contract without a regenerated file
// (or a hand-edited generated file) fails here.
func TestGeneratedSchemaMatchesContract(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "packages", "core", "src", "api", "schema.gen.ts"))
	if err != nil {
		t.Fatal(err)
	}
	pathLine := regexp.MustCompile(`^    "(/[^"]*)": \{$`)
	methodLine := regexp.MustCompile(`^        (get|put|post|delete|patch): operations\[`)
	got := map[string]bool{}
	cur := ""
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "export type webhooks") {
			break
		}
		if m := pathLine.FindStringSubmatch(line); m != nil {
			cur = m[1]
		} else if m := methodLine.FindStringSubmatch(line); m != nil && cur != "" {
			got[norm(m[1], cur)] = true
		}
	}
	want := contractRoutes(t)
	if len(got) < 40 {
		t.Fatalf("parsed only %d operations from schema.gen.ts; update the parser", len(got))
	}
	for r := range want {
		if !got[r] {
			t.Errorf("contract has %q but schema.gen.ts does not (regenerate: pnpm api:types)", r)
		}
	}
	for r := range got {
		if !want[r] {
			t.Errorf("schema.gen.ts has %q but the contract does not (stale or hand-edited)", r)
		}
	}
}

// Every error code the server can emit must be documented in errors.md, the
// document the clients are written against.
func TestEmittedErrorCodesAreDocumented(t *testing.T) {
	doc, err := os.ReadFile(filepath.Join("..", "..", "docs", "api", "errors.md"))
	if err != nil {
		t.Fatal(err)
	}
	codeRe := regexp.MustCompile(`writeErr\(w, [A-Za-z.0-9_]+, "([a-z_]+)"`)
	files, _ := filepath.Glob("*.go")
	found := 0
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, _ := os.ReadFile(f) // #nosec G304 -- globbed own package sources
		for _, m := range codeRe.FindAllStringSubmatch(string(b), -1) {
			found++
			if !strings.Contains(string(doc), "`"+m[1]+"`") {
				t.Errorf("%s emits error code %q that errors.md does not document", f, m[1])
			}
		}
	}
	if found < 10 {
		t.Fatalf("found only %d writeErr codes; update the parser", found)
	}
}
