// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"strings"
	"testing"
)

// R6.4 guards: what the environment can and cannot switch on.

func env(t *testing.T, kv map[string]string) {
	t.Helper()
	for _, k := range []string{
		"OPENGLASS_JWT_SECRET", "OPENGLASS_DEV_MODE", "OPENGLASS_DEMO_OTP", "OPENGLASS_DEMO_EMAIL_SUFFIX",
		"OPENGLASS_TRUSTED_PROXIES", "OPENGLASS_LISTEN", "OPENGLASS_OTP_MAX_ATTEMPTS", "OPENGLASS_ACCESS_TTL_S",
	} {
		t.Setenv(k, "")
	}
	for k, v := range kv {
		t.Setenv(k, v)
	}
}

const strong = "0123456789abcdef0123456789abcdef0123456789abcdef"

func TestFromEnv_ProductionStartNeedsASecretAndRefusesDemoAccess(t *testing.T) {
	env(t, nil)
	if _, err := FromEnv(); err == nil {
		t.Fatal("no secret and no dev mode must stop the server")
	}
	env(t, map[string]string{"OPENGLASS_JWT_SECRET": strong})
	cfg, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DevMode || cfg.DemoOTP != "" || len(cfg.TrustedProxies) != 0 {
		t.Errorf("a plain production start must be quiet: dev=%v demo=%q proxies=%d", cfg.DevMode, cfg.DemoOTP, len(cfg.TrustedProxies))
	}
	env(t, map[string]string{"OPENGLASS_JWT_SECRET": strong, "OPENGLASS_DEMO_OTP": "123456", "OPENGLASS_DEMO_EMAIL_SUFFIX": "@demo.example.org"})
	if _, err := FromEnv(); err == nil || !strings.Contains(err.Error(), "DEV_MODE") {
		t.Errorf("demo access without dev mode must be refused, got %v", err)
	}
}

func TestFromEnv_DevModeIsExactlyOne(t *testing.T) {
	for _, v := range []string{"true", "yes", "on", "0", "01", " 1"} {
		env(t, map[string]string{"OPENGLASS_JWT_SECRET": strong, "OPENGLASS_DEV_MODE": v})
		cfg, err := FromEnv()
		if err != nil || cfg.DevMode {
			t.Errorf("DEV_MODE=%q must not enable dev mode (err=%v)", v, err)
		}
	}
	env(t, map[string]string{"OPENGLASS_JWT_SECRET": strong, "OPENGLASS_DEV_MODE": "1"})
	if cfg, err := FromEnv(); err != nil || !cfg.DevMode {
		t.Errorf("DEV_MODE=1 must enable it (err=%v)", err)
	}
}

func TestFromEnv_DemoCodeShapeAndNoAccidentalMatches(t *testing.T) {
	base := map[string]string{"OPENGLASS_JWT_SECRET": strong, "OPENGLASS_DEV_MODE": "1", "OPENGLASS_DEMO_EMAIL_SUFFIX": "@demo.example.org"}
	for _, bad := range []string{"12345", "1234567", "12345a", "      "} {
		env(t, base)
		t.Setenv("OPENGLASS_DEMO_OTP", bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("demo code %q must be refused", bad)
		}
	}
	env(t, base)
	t.Setenv("OPENGLASS_DEMO_OTP", "123456")
	cfg, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.DemoOTPFor("guest@demo.example.org", "123456") {
		t.Error("the demo code must sign in a demo address")
	}
	for _, c := range []struct{ email, code string }{
		{"real@gmail.com", "123456"}, {"guest@demo.example.org", "123457"}, {"guest@demo.example.org", ""}, {"demo.example.org", "123456x"},
	} {
		if cfg.DemoOTPFor(c.email, c.code) {
			t.Errorf("DemoOTPFor(%q, %q) must be false", c.email, c.code)
		}
	}
}

func TestFromEnv_BadNumbersFallBackInsteadOfDisablingProtection(t *testing.T) {
	env(t, map[string]string{"OPENGLASS_JWT_SECRET": strong, "OPENGLASS_OTP_MAX_ATTEMPTS": "0", "OPENGLASS_ACCESS_TTL_S": "-5"})
	cfg, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.OtpMaxAttempts != 5 || cfg.AccessTokenTTL.Seconds() != 900 {
		t.Errorf("zero or negative values must fall back to the safe defaults, got attempts=%d ttl=%v", cfg.OtpMaxAttempts, cfg.AccessTokenTTL)
	}
}

// F-7.4: any non-empty secret is accepted, even one character.
func TestFromEnv_RejectsWeakSecrets(t *testing.T) {
	t.Skip("F-7.4: a one-character OPENGLASS_JWT_SECRET is accepted; enable with the fix slice")
	env(t, map[string]string{"OPENGLASS_JWT_SECRET": "a"})
	if _, err := FromEnv(); err == nil {
		t.Error("a secret shorter than 32 bytes must be refused outside dev mode")
	}
}

// F-R6.19: dev mode without a secret falls back to a constant published in the
// source, so every token on that server can be forged by anyone.
func TestFromEnv_DevFallbackSecretOnlyOnLoopback(t *testing.T) {
	t.Skip("F-R6.19: DEV_MODE=1 without a secret uses the public constant on any listen address; enable with the fix slice")
	env(t, map[string]string{"OPENGLASS_DEV_MODE": "1", "OPENGLASS_LISTEN": ":8081"})
	if _, err := FromEnv(); err == nil {
		t.Error("the published fallback secret must not be usable on a non-loopback listen address")
	}
}

// F-R6.21: the demo code can be bound to a REAL mail domain.
func TestFromEnv_DemoSuffixMustBeAReservedName(t *testing.T) {
	t.Skip("F-R6.21: OPENGLASS_DEMO_EMAIL_SUFFIX=@gmail.com is accepted and the fixed code then signs in as any gmail address; enable with the fix slice")
	env(t, map[string]string{"OPENGLASS_JWT_SECRET": strong, "OPENGLASS_DEV_MODE": "1", "OPENGLASS_DEMO_OTP": "123456", "OPENGLASS_DEMO_EMAIL_SUFFIX": "@gmail.com"})
	if _, err := FromEnv(); err == nil {
		t.Error("the demo suffix must be a non-routable name (demo.*, .invalid, .test, .example)")
	}
}

// F-R6.22: trusting 0.0.0.0/0 turns the forwarded header back into a free input.
func TestParseTrustedProxies_RefusesTheWholeInternet(t *testing.T) {
	t.Skip("F-R6.22: 0.0.0.0/0 and ::/0 are accepted as trusted proxies; enable with the fix slice")
	for _, v := range []string{"0.0.0.0/0", "::/0", "0.0.0.0/1"} {
		if _, err := ParseTrustedProxies(v); err == nil {
			t.Errorf("%q trusts every client and must be refused", v)
		}
	}
}
