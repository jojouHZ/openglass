// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"net/http"
	"strings"
	"testing"
)

// R1.7 guards for the HTTP layer: hardening headers on every API answer
// (including errors) and a hard cap on JSON request bodies.
func TestHTTP_SecurityHeadersOnEveryAnswer(t *testing.T) {
	ts, _, _ := newServer(t)
	for _, c := range []struct{ method, path string }{
		{"GET", "/api/v1/users/me"},          // 401
		{"GET", "/api/v1/no-such"},           // 404 from the mux
		{"POST", "/api/v1/auth/otp/request"}, // 400
	} {
		req, _ := http.NewRequest(c.method, ts.URL+c.path, strings.NewReader("{"))
		resp, err := ts.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		for h, want := range map[string]string{
			"X-Content-Type-Options": "nosniff",
			"Referrer-Policy":        "no-referrer",
		} {
			if got := resp.Header.Get(h); got != want {
				t.Errorf("%s %s (%d): %s = %q, want %q", c.method, c.path, resp.StatusCode, h, got, want)
			}
		}
		if csp := resp.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "default-src 'none'") {
			t.Errorf("%s %s: CSP missing or weak: %q", c.method, c.path, csp)
		}
	}
}

func TestHTTP_OversizedJSONBodyIsRefused(t *testing.T) {
	ts, _, _ := newServer(t)
	big := `{"email":"` + strings.Repeat("a", 2<<20) + `@x.io"}`
	resp, err := ts.Client().Post(ts.URL+"/api/v1/auth/otp/request", "application/json", strings.NewReader(big))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode < 400 || resp.StatusCode >= 500 {
		t.Errorf("a 2 MiB JSON body must be a 4xx, got %d", resp.StatusCode)
	}
}
