// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// ogadmin — the operator's tool for an OpenGlass instance.
//
//	ogadmin reports list [--status open|resolved|all]
//	ogadmin reports resolve <id> [--note "..."]
//	ogadmin invites create [--count N] [--uses N] [--days 1..30]
//	ogadmin invites list
//
// It talks to the database directly (OPENGLASS_PG_DSN, like the server), so
// it needs credentials and adds no network surface. Plain text only.
package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"

	"github.com/jojouHZ/openglass/internal/config"
	"github.com/jojouHZ/openglass/internal/store"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if len(os.Args) < 2 || os.Args[1] == "-h" || os.Args[1] == "--help" {
		_, _ = fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	cfg := config.AdminFromEnv()
	pg, err := store.NewPG(ctx, cfg.PgDSN)
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, "ogadmin: postgres:", err)
		os.Exit(1)
	}
	defer pg.Close()
	os.Exit(run(ctx, os.Args[1:], os.Stdout, os.Stderr, pg))
}

// run executes one command and returns the process exit code:
// 0 ok, 1 failure, 2 usage error.
func run(ctx context.Context, args []string, out, errOut io.Writer, st store.AdminStore) int {
	if len(args) < 2 {
		_, _ = fmt.Fprint(errOut, usage)
		return 2
	}
	var err error
	switch args[0] + " " + args[1] {
	case "reports list":
		err = reportsList(ctx, args[2:], out, st)
	case "reports resolve":
		err = reportsResolve(ctx, args[2:], out, st)
	case "invites create":
		err = invitesCreate(ctx, args[2:], out, st)
	case "invites list":
		err = invitesList(ctx, args[2:], out, st)
	default:
		_, _ = fmt.Fprint(errOut, usage)
		return 2
	}
	if err == nil {
		return 0
	}
	_, _ = fmt.Fprintln(errOut, "ogadmin:", err)
	if _, ok := err.(usageError); ok {
		return 2
	}
	return 1
}

type usageError string

func (e usageError) Error() string { return string(e) }

const usage = `usage:
  ogadmin reports list [--status open|resolved|all]
  ogadmin reports resolve <id> [--note "..."]
  ogadmin invites create [--count N] [--uses N] [--days 1..30]   (default 30; codes always expire)
  ogadmin invites list

environment: OPENGLASS_PG_DSN (same as the server)
`
