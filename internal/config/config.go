// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Package config — env-based server configuration (compose-ready).
package config

import (
	"crypto/subtle"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	ListenAddr string // ":8080"
	PgDSN      string // postgres://…
	RedisAddr  string // "localhost:6379"

	JWTSecret         []byte
	AccessTokenTTL    time.Duration // 15m per contract (accessTokenExpiresInS 900)
	RefreshTokenTTL   time.Duration // 30d
	OtpTTL            time.Duration // 600s per contract
	OtpResendCooldown time.Duration // 60s — contract constant OTP_RESEND_COOLDOWN_S
	OtpMaxAttempts    int

	// DevMode enables the log-only OTP sender and verbose errors.
	// MUST be false in production.
	DevMode bool

	// UploadsDir is where attachment blobs are written (metadata in PG).
	UploadsDir string

	// Demo access (test servers only, requires DevMode): a fixed 6-digit
	// code that completes the e-mail login ONLY for addresses ending in
	// DemoEmailSuffix — fake addresses nobody can read mail at — so a demo
	// guest can sign in with an invite code and no inbox. Real e-mails are
	// never affected. Both empty = off (the default).
	DemoOTP         string
	DemoEmailSuffix string

	// TrustedProxies are the reverse proxies whose X-Forwarded-For header is
	// believed (OPENGLASS_TRUSTED_PROXIES, comma-separated CIDRs or IPs).
	// Empty (the default) trusts none: the client address is the TCP peer and
	// a forged header cannot dodge the per-IP limits.
	TrustedProxies []*net.IPNet
}

// ParseTrustedProxies parses a comma-separated list of CIDRs or bare IPs.
func ParseTrustedProxies(list string) ([]*net.IPNet, error) {
	var out []*net.IPNet
	for _, raw := range strings.Split(list, ",") {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		if !strings.Contains(raw, "/") {
			ip := net.ParseIP(raw)
			if ip == nil {
				return nil, fmt.Errorf("OPENGLASS_TRUSTED_PROXIES: %q is not an IP or CIDR", raw)
			}
			bits := 32
			if ip.To4() == nil {
				bits = 128
			}
			raw = fmt.Sprintf("%s/%d", ip, bits)
		}
		_, n, err := net.ParseCIDR(raw)
		if err != nil {
			return nil, fmt.Errorf("OPENGLASS_TRUSTED_PROXIES: %w", err)
		}
		out = append(out, n)
	}
	return out, nil
}

// DemoOTPFor reports whether code is the demo code AND email is a demo address.
// Constant-time on the code; the suffix is not secret.
func (c *Config) DemoOTPFor(email, code string) bool {
	if c.DemoOTP == "" || c.DemoEmailSuffix == "" || len(code) != len(c.DemoOTP) {
		return false
	}
	if !strings.HasSuffix(strings.ToLower(email), strings.ToLower(c.DemoEmailSuffix)) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(code), []byte(c.DemoOTP)) == 1
}

// #nosec G101 — local dev default (the compose database), overridden by OPENGLASS_PG_DSN
const defaultPgDSN = "postgres://openglass:openglass_dev@localhost:5432/openglass"

// CheckWritableDir fails if files cannot be created in dir — run at start-up so
// a mis-owned uploads volume stops the server immediately instead of failing
// every attachment upload later.
func CheckWritableDir(dir string) error {
	f, err := os.CreateTemp(dir, ".write-probe-*")
	if err != nil {
		return fmt.Errorf("directory %q is not writable: %w", dir, err)
	}
	name := f.Name()
	_ = f.Close()
	return os.Remove(name)
}

// AdminConfig — what the operator CLI (cmd/ogadmin) needs: the database only.
type AdminConfig struct {
	PgDSN string // postgres://…
}

// AdminFromEnv reads the operator CLI's configuration (no JWT secret needed).
func AdminFromEnv() AdminConfig {
	return AdminConfig{PgDSN: get("OPENGLASS_PG_DSN", defaultPgDSN)}
}

func FromEnv() (*Config, error) {
	secret := os.Getenv("OPENGLASS_JWT_SECRET")
	dev := os.Getenv("OPENGLASS_DEV_MODE") == "1"
	if secret == "" {
		if !dev {
			return nil, fmt.Errorf("OPENGLASS_JWT_SECRET is required (or set OPENGLASS_DEV_MODE=1)")
		}
		// #nosec G101 — dev-mode fallback secret, gated on OPENGLASS_DEV_MODE=1
		// (production path returns an error above)
		secret = "dev-only-insecure-secret"
	}
	demoOTP, demoSuffix := os.Getenv("OPENGLASS_DEMO_OTP"), strings.ToLower(os.Getenv("OPENGLASS_DEMO_EMAIL_SUFFIX"))
	if demoOTP != "" || demoSuffix != "" {
		switch {
		case !dev:
			return nil, fmt.Errorf("demo access (OPENGLASS_DEMO_OTP) works only with OPENGLASS_DEV_MODE=1 — never on a production server")
		case len(demoOTP) != 6 || strings.Trim(demoOTP, "0123456789") != "":
			return nil, fmt.Errorf("OPENGLASS_DEMO_OTP must be exactly 6 digits")
		case !strings.HasPrefix(demoSuffix, "@") || !strings.Contains(demoSuffix, ".") || len(demoSuffix) < 6:
			return nil, fmt.Errorf("OPENGLASS_DEMO_EMAIL_SUFFIX is required with the demo code and must look like @demo.example.org")
		}
	}
	proxies, err := ParseTrustedProxies(os.Getenv("OPENGLASS_TRUSTED_PROXIES"))
	if err != nil {
		return nil, err
	}
	return &Config{
		// :8080 is owned by the TEI embedder in compose — server on :8081 in compose — server on :8081
		ListenAddr:        get("OPENGLASS_LISTEN", ":8081"),
		PgDSN:             get("OPENGLASS_PG_DSN", defaultPgDSN),
		RedisAddr:         get("OPENGLASS_REDIS_ADDR", "localhost:6379"),
		JWTSecret:         []byte(secret),
		AccessTokenTTL:    getDur("OPENGLASS_ACCESS_TTL_S", 900),
		RefreshTokenTTL:   getDur("OPENGLASS_REFRESH_TTL_S", 30*24*3600),
		OtpTTL:            getDur("OPENGLASS_OTP_TTL_S", 600),
		OtpResendCooldown: 60 * time.Second, // contract constant — not configurable
		OtpMaxAttempts:    getInt("OPENGLASS_OTP_MAX_ATTEMPTS", 5),
		DevMode:           dev,
		UploadsDir:        get("OPENGLASS_UPLOADS_DIR", "data/uploads"),
		DemoOTP:           demoOTP,
		DemoEmailSuffix:   demoSuffix,
		TrustedProxies:    proxies,
	}, nil
}

func get(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func getDur(key string, defS int) time.Duration {
	if v, err := strconv.Atoi(os.Getenv(key)); err == nil && v > 0 {
		return time.Duration(v) * time.Second
	}
	return time.Duration(defS) * time.Second
}

func getInt(key string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(key)); err == nil && v > 0 {
		return v
	}
	return def
}
