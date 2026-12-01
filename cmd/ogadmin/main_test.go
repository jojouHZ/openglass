// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jojouHZ/openglass/internal/store"
)

// fullStore — the operator surface plus what the tests need to seed.
type fullStore interface {
	store.AdminStore
	store.AuthStore
	store.ChatStore
}

func exec(t *testing.T, st store.AdminStore, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := run(context.Background(), args, &out, &errb, st)
	return code, out.String(), errb.String()
}

func TestOgadmin_Mem(t *testing.T) { runOgadmin(t, store.NewMem()) }
func TestOgadmin_PG(t *testing.T) {
	dsn := os.Getenv("OPENGLASS_TEST_PG_DSN")
	if dsn == "" {
		t.Skip("OPENGLASS_TEST_PG_DSN not set")
	}
	pg, err := store.NewPG(context.Background(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pg.Close)
	if err := store.Migrate(context.Background(), pg.Pool()); err != nil {
		t.Fatal(err)
	}
	runOgadmin(t, pg)
}

func runOgadmin(t *testing.T, st fullStore) {
	ctx := context.Background()
	suffix := fmt.Sprintf("%s-%d", strings.ReplaceAll(t.Name(), "/", "-"), time.Now().UnixNano())
	a, err := st.CreateUser(ctx, "oa-"+suffix+"@x.io")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.CreateUser(ctx, "ob-"+suffix+"@x.io")
	if err != nil {
		t.Fatal(err)
	}

	// ---- reports ----
	evil := "rude\x1b[2J\x1b]0;pwned\x07 \u202e text"
	rep, err := st.CreateReport(ctx, a.ID, b.ID, evil)
	if err != nil {
		t.Fatal(err)
	}
	code, out, _ := exec(t, st, "reports", "list")
	if code != 0 || !strings.Contains(out, rep.ID) || !strings.Contains(out, "open") {
		t.Fatalf("list: %d %q", code, out)
	}
	// user-controlled text never reaches the terminal raw
	if strings.ContainsAny(out, "\x1b\x07") || strings.Contains(out, "\u202e") {
		t.Fatalf("control characters leaked into the output: %q", out)
	}
	if !strings.Contains(out, `\x1b`) {
		t.Fatalf("escape should be shown quoted: %q", out)
	}

	if code, _, e := exec(t, st, "reports", "resolve", "00000000-0000-4000-8000-000000000000"); code != 1 || !strings.Contains(e, "no report") {
		t.Fatalf("resolve unknown: %d %q", code, e)
	}
	if code, out, _ := exec(t, st, "reports", "resolve", rep.ID, "--note", "warned them"); code != 0 || !strings.Contains(out, "resolved") {
		t.Fatalf("resolve: %d %q", code, out)
	}
	if _, out, _ := exec(t, st, "reports", "list"); strings.Contains(out, rep.ID) {
		t.Fatalf("a resolved report must leave the default (open) list: %q", out)
	}
	if code, out, _ := exec(t, st, "reports", "list", "--status", "resolved"); code != 0 ||
		!strings.Contains(out, rep.ID) || !strings.Contains(out, "warned them") {
		t.Fatalf("resolved list: %d %q", code, out)
	}
	if code, out, _ := exec(t, st, "reports", "list", "--status", "all"); code != 0 || !strings.Contains(out, rep.ID) {
		t.Fatalf("all list: %d %q", code, out)
	}
	if code, _, _ := exec(t, st, "reports", "list", "--status", "bogus"); code != 2 {
		t.Fatalf("bad status must be a usage error, got %d", code)
	}
	if code, _, e := exec(t, st, "reports", "resolve", "not-a-uuid"); code != 2 || !strings.Contains(e, "uuid") {
		t.Fatalf("a malformed id must be a usage error, got %d %q", code, e)
	}
	if code, _, _ := exec(t, st, "reports", "resolve", "--note", "x"); code != 2 {
		t.Fatalf("missing id must be a usage error, got %d", code)
	}

	// ---- invites ----
	// a code always expires: default 30 days, ceiling 30 days, never "forever"
	code, out, _ = exec(t, st, "invites", "create")
	if code != 0 {
		t.Fatalf("default create: %d", code)
	}
	var def store.Invite
	all, _ := st.ListInvites(ctx)
	for _, i := range all {
		if i.Code == strings.TrimSpace(out) {
			def = i
		}
	}
	if def.ExpiresAt == nil || time.Until(*def.ExpiresAt) < 29*24*time.Hour || time.Until(*def.ExpiresAt) > 31*24*time.Hour {
		t.Fatalf("default expiry should be ~30 days: %+v", def)
	}
	code, out, _ = exec(t, st, "invites", "create", "--count", "3", "--uses", "2", "--days", "7")
	codes := strings.Fields(out)
	re := regexp.MustCompile(`^GLS-[A-HJ-NP-Z2-9]{8}$`)
	if code != 0 || len(codes) != 3 {
		t.Fatalf("create: %d %q", code, out)
	}
	seen := map[string]bool{}
	for _, c := range codes {
		if !re.MatchString(c) || seen[c] {
			t.Fatalf("bad or duplicate code %q", c)
		}
		seen[c] = true
		ok, err := st.InviteValid(ctx, c)
		if err != nil || !ok {
			t.Fatalf("created code must be valid for sign-up: %q %v %v", c, ok, err)
		}
	}
	code, out, _ = exec(t, st, "invites", "list")
	if code != 0 {
		t.Fatalf("list: %d", code)
	}
	for _, c := range codes {
		if !strings.Contains(out, c+"  uses left: 2") {
			t.Fatalf("list misses %s: %q", c, out)
		}
	}
	for _, bad := range [][]string{
		{"invites", "create", "--count", "0"},
		{"invites", "create", "--count", "101"},
		{"invites", "create", "--uses", "0"},
		{"invites", "create", "--days", "-1"},
		{"invites", "create", "--days", "0"},  // "never" is not an option
		{"invites", "create", "--days", "31"}, // above the ceiling
		{"invites", "create", "extra"},
		{"invites", "create", "--nope"},
	} {
		if code, _, e := exec(t, st, bad...); code != 2 || e == "" {
			t.Fatalf("%v: want usage error, got %d %q", bad, code, e)
		}
	}

	// ---- usage ----
	for _, args := range [][]string{{}, {"reports"}, {"nonsense", "list"}} {
		if code, _, e := exec(t, st, args...); code != 2 || !strings.Contains(e, "usage") {
			t.Fatalf("%v: want usage, got %d", args, code)
		}
	}
}

func TestOgadmin_DeletedAccountsStayInReports(t *testing.T) {
	// the output marks a report whose account is gone, keeping the tag snapshot
	rep := store.Report{ID: "r1", ReporterTag: "ann#0001", TargetTag: "bob#0002", Reason: "x", Status: "open"}
	var out bytes.Buffer
	fake := fakeAdmin{reports: []store.Report{rep}}
	if err := reportsList(context.Background(), nil, &out, fake); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), `"ann#0001" (account deleted) -> "bob#0002" (account deleted)`) {
		t.Fatalf("got %q", out.String())
	}
}

type fakeAdmin struct{ reports []store.Report }

func (f fakeAdmin) ListReports(context.Context, string) ([]store.Report, error) {
	return f.reports, nil
}
func (fakeAdmin) ResolveReport(context.Context, string, string) error         { return nil }
func (fakeAdmin) CreateInvite(context.Context, string, int, *time.Time) error { return nil }
func (fakeAdmin) ListInvites(context.Context) ([]store.Invite, error)         { return nil, nil }
