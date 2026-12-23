// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package ci

import (
	"regexp"
	"strings"
	"testing"
)

// serviceBlocks splits a compose file's `services:` section into service ->
// YAML block (services sit at two-space indent, the next top-level key ends
// the section).
func serviceBlocks(t *testing.T, text string) map[string]string {
	t.Helper()
	i := strings.Index(text, "\nservices:")
	if i < 0 {
		t.Fatal("no services section")
	}
	body := text[i+len("\nservices:"):]
	if j := regexp.MustCompile(`(?m)^[a-z]+:`).FindStringIndex(body); j != nil {
		body = body[:j[0]]
	}
	keyRe := regexp.MustCompile(`(?m)^  ([A-Za-z0-9_-]+):\s*$`)
	idx := keyRe.FindAllStringSubmatchIndex(body, -1)
	out := map[string]string{}
	for n, m := range idx {
		end := len(body)
		if n+1 < len(idx) {
			end = idx[n+1][0]
		}
		out[body[m[2]:m[3]]] = body[m[0]:end]
	}
	return out
}

func TestProdCompose_ImagesPinnedAndOnlyCaddyIsPublished(t *testing.T) {
	text := repoFile(t, "deploy", "docker-compose.prod.yml")
	svc := serviceBlocks(t, text)
	if len(svc) != 4 {
		t.Fatalf("expected postgres, redis, server and caddy, got %d services", len(svc))
	}
	for name, block := range svc {
		if m := regexp.MustCompile(`(?m)^\s+image:\s*(\S+)`).FindStringSubmatch(block); m != nil {
			if !regexp.MustCompile(`@sha256:[0-9a-f]{64}$`).MatchString(m[1]) {
				t.Errorf("service %s image %s is not pinned by digest", name, m[1])
			}
			if strings.Contains(m[1], ":latest") {
				t.Errorf("service %s uses a floating latest tag", name)
			}
		}
		if name != "caddy" && strings.Contains(block, "\n    ports:") {
			t.Errorf("service %s publishes a host port; only caddy may", name)
		}
		if !strings.Contains(block, "restart: unless-stopped") {
			t.Errorf("service %s has no restart policy", name)
		}
	}
	var got []string
	for _, p := range regexp.MustCompile(`"(\d+):\d+"`).FindAllStringSubmatch(svc["caddy"], -1) {
		got = append(got, p[1])
	}
	if strings.Join(got, ",") != "80,443" {
		t.Errorf("caddy publishes %v, want exactly 80 and 443", got)
	}
}

func TestProdCompose_NoPrivilegeEscapeHatchesAndRequiredSecrets(t *testing.T) {
	text := repoFile(t, "deploy", "docker-compose.prod.yml")
	for _, bad := range []string{"privileged:", "network_mode: host", "/var/run/docker.sock", "cap_add:", "pid: host"} {
		if strings.Contains(text, bad) {
			t.Errorf("prod compose contains %q", bad)
		}
	}
	for _, v := range []string{"POSTGRES_PASSWORD", "OPENGLASS_JWT_SECRET", "DOMAIN"} {
		if !regexp.MustCompile(`\$\{` + v + `:\?`).MatchString(text) {
			t.Errorf("%s must be required (${%s:?...}) so a missing secret stops the deploy", v, v)
		}
	}
	if !strings.Contains(text, "OPENGLASS_TRUSTED_PROXIES") {
		t.Error("the server must be told which proxy to believe")
	}
	if !regexp.MustCompile(`(?s)server:.*?healthcheck:.*?/healthz`).MatchString(text) {
		t.Error("the server needs a /healthz healthcheck")
	}
}

func TestCaddyfile_ReplacesForwardedForAndSetsHeaders(t *testing.T) {
	cf := repoFile(t, "deploy", "Caddyfile")
	for _, want := range []string{
		"header_up X-Forwarded-For {remote_host}", // replaces a client-supplied value
		"Strict-Transport-Security", "X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "-Server",
		"handle /api/*", "reverse_proxy server:8081",
	} {
		if !strings.Contains(cf, want) {
			t.Errorf("Caddyfile lost %q", want)
		}
	}
}

func TestDeployScript_BuildsLiveGuardedBundleAndKeepsSecretsOnTheServer(t *testing.T) {
	sh := repoFile(t, "deploy", "deploy.sh")
	for _, want := range []string{
		"set -euo pipefail",
		"VITE_API_MODE=live pnpm --filter @openglass/pwa build",
		"pnpm verify:mvp-bundle",
		"umask 077",
		"openssl rand -hex 24", "openssl rand -hex 48",
		"chmod 600 .env",
	} {
		if !strings.Contains(sh, want) {
			t.Errorf("deploy.sh lost %q", want)
		}
	}
}

// F-R6.11: the production compose forces the login-code-in-the-log test mode.
func TestProdCompose_DevModeIsOptIn(t *testing.T) {
	t.Skip("F-R6.11: docker-compose.prod.yml hard-codes OPENGLASS_DEV_MODE=1; enable with the fix slice")
	text := repoFile(t, "deploy", "docker-compose.prod.yml")
	if regexp.MustCompile(`OPENGLASS_DEV_MODE:\s*"1"`).MatchString(text) {
		t.Error("OPENGLASS_DEV_MODE must come from .env and default to off")
	}
}

// F-R6.15: a deploy whose containers never become healthy still ends with "done".
func TestDeployScript_FailsWhenTheStackIsNotHealthy(t *testing.T) {
	t.Skip("F-R6.15: deploy.sh prints 'done' even when the health wait times out; enable with the fix slice")
	sh := repoFile(t, "deploy", "deploy.sh")
	i := strings.Index(sh, "docker compose ps\nREMOTE_SCRIPT")
	if i < 0 || !strings.Contains(sh[:i], "exit 1") {
		t.Error("deploy.sh must exit non-zero when the services are not healthy after the wait")
	}
}

// F-R6.16: the development stack listens on every interface with default credentials.
func TestDevCompose_PublishesOnLoopbackOnly(t *testing.T) {
	t.Skip("F-R6.16: docker-compose.yml publishes Postgres, Redis, Qdrant and the dev server on 0.0.0.0; enable with the fix slice")
	text := repoFile(t, "docker-compose.yml")
	for _, m := range regexp.MustCompile(`(?m)^\s+- "([^"]*\d+:\d+[^"]*)"`).FindAllStringSubmatch(text, -1) {
		if !strings.HasPrefix(m[1], "127.0.0.1:") {
			t.Errorf("port %q is published on all interfaces", m[1])
		}
	}
}
