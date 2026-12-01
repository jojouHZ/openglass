// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"context"
	"crypto/rand"
	"errors"
	"flag"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jojouHZ/openglass/internal/store"
)

var uuidRe = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// maxInviteDays — an invite code is the only way to register, so it must
// not live forever: 30 days is both the default and the ceiling.
const maxInviteDays = 30

func newFlags(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	return fs
}

func parse(fs *flag.FlagSet, args []string) error {
	if err := fs.Parse(args); err != nil {
		return usageError(err.Error())
	}
	return nil
}

// safe quotes user-supplied text: control characters and terminal escape
// sequences in a report must never reach the operator's terminal raw.
func safe(s string) string { return strconv.QuoteToGraphic(s) }

func reportsList(ctx context.Context, args []string, out io.Writer, st store.AdminStore) error {
	fs := newFlags("reports list")
	status := fs.String("status", "open", "open|resolved|all")
	if err := parse(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return usageError("reports list takes no arguments")
	}
	filter := *status
	switch filter {
	case "all":
		filter = ""
	case "open", "resolved":
	default:
		return usageError("--status must be open, resolved or all")
	}
	reports, err := st.ListReports(ctx, filter)
	if err != nil {
		return err
	}
	if len(reports) == 0 {
		_, _ = fmt.Fprintln(out, "no reports")
		return nil
	}
	for _, r := range reports {
		_, _ = fmt.Fprintf(out, "%s  %s  %s  %s -> %s\n",
			r.ID, r.CreatedAt.UTC().Format(time.RFC3339), r.Status,
			orGone(r.ReporterTag, r.ReporterID), orGone(r.TargetTag, r.TargetUserID))
		_, _ = fmt.Fprintf(out, "  reason: %s\n", safe(r.Reason))
		if r.ResolvedAt != nil {
			_, _ = fmt.Fprintf(out, "  resolved: %s", r.ResolvedAt.UTC().Format(time.RFC3339))
			if r.ResolvedNote != nil {
				_, _ = fmt.Fprintf(out, "  note: %s", safe(*r.ResolvedNote))
			}
			_, _ = fmt.Fprintln(out)
		}
	}
	return nil
}

// orGone — the tag snapshot, marked when the account no longer exists.
func orGone(tag string, id *string) string {
	if tag == "" {
		tag = "(no tag)"
	}
	if id == nil {
		return safe(tag) + " (account deleted)"
	}
	return safe(tag)
}

func reportsResolve(ctx context.Context, args []string, out io.Writer, st store.AdminStore) error {
	fs := newFlags("reports resolve")
	note := fs.String("note", "", "free-text note stored with the report")
	// the id comes first: ogadmin reports resolve <id> --note "..."
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return usageError("reports resolve needs a report id first")
	}
	id := args[0]
	if !uuidRe.MatchString(id) {
		return usageError("report id must be a uuid (see `ogadmin reports list`)")
	}
	if err := parse(fs, args[1:]); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return usageError("unexpected arguments after the flags")
	}
	if err := st.ResolveReport(ctx, id, *note); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return fmt.Errorf("no report with id %s", safe(id))
		}
		return err
	}
	_, _ = fmt.Fprintln(out, "resolved", id)
	return nil
}

// inviteCode — GLS-XXXXXXXX from an unambiguous alphabet (no 0/O/1/I).
func inviteCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	var sb strings.Builder
	sb.WriteString("GLS-")
	for _, x := range b {
		sb.WriteByte(alphabet[int(x)%len(alphabet)])
	}
	return sb.String(), nil
}

func invitesCreate(ctx context.Context, args []string, out io.Writer, st store.AdminStore) error {
	fs := newFlags("invites create")
	count := fs.Int("count", 1, "how many codes")
	uses := fs.Int("uses", 1, "uses per code")
	days := fs.Int("days", maxInviteDays, "expire after N days (1..30)")
	if err := parse(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return usageError("invites create takes no arguments")
	}
	if *count < 1 || *count > 100 || *uses < 1 || *uses > 1000 || *days < 1 || *days > maxInviteDays {
		return usageError("--count 1..100, --uses 1..1000, --days 1..30 (invite codes always expire)")
	}
	t := time.Now().Add(time.Duration(*days) * 24 * time.Hour)
	expires := &t
	for i := 0; i < *count; i++ {
		for attempt := 0; ; attempt++ {
			code, err := inviteCode()
			if err != nil {
				return err
			}
			err = st.CreateInvite(ctx, code, *uses, expires)
			if errors.Is(err, store.ErrConflict) && attempt < 5 {
				continue // astronomically unlikely collision — draw again
			}
			if err != nil {
				return err
			}
			_, _ = fmt.Fprintln(out, code)
			break
		}
	}
	return nil
}

func invitesList(ctx context.Context, args []string, out io.Writer, st store.AdminStore) error {
	if len(args) != 0 {
		return usageError("invites list takes no arguments")
	}
	invites, err := st.ListInvites(ctx)
	if err != nil {
		return err
	}
	if len(invites) == 0 {
		_, _ = fmt.Fprintln(out, "no invites")
		return nil
	}
	for _, i := range invites {
		exp := "never"
		if i.ExpiresAt != nil {
			exp = i.ExpiresAt.UTC().Format(time.RFC3339)
		}
		_, _ = fmt.Fprintf(out, "%s  uses left: %d  expires: %s\n", i.Code, i.UsesLeft, exp)
	}
	return nil
}
