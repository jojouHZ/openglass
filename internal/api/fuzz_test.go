// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jojouHZ/openglass/internal/api"
	"github.com/jojouHZ/openglass/internal/auth"
	"github.com/jojouHZ/openglass/internal/config"
	"github.com/jojouHZ/openglass/internal/store"
)

// The request validators sit on the trust boundary: bodies come from
// anyone with a token (or from anyone at all for sign-in). Whatever the bytes
// are, the server must answer with a client error or success, never a 5xx or
// a panic. Each target builds one in-memory server and fires raw bodies at it.

type fuzzEnv struct {
	url    string
	token  string
	chatID string
}

func (e *fuzzEnv) do(method, path string, body []byte, token string) (int, []byte) {
	req, err := http.NewRequest(method, e.url+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, nil
	}
	defer func() { _ = resp.Body.Close() }()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, out
}

func newFuzzEnv(f *testing.F) *fuzzEnv {
	f.Helper()
	ctx := context.Background()
	st := store.NewMem()
	cfg := &config.Config{
		JWTSecret: []byte("fuzz-secret"), AccessTokenTTL: time.Hour, RefreshTokenTTL: time.Hour,
		OtpTTL: 10 * time.Minute, OtpResendCooldown: time.Minute, OtpMaxAttempts: 5, DevMode: true,
		UploadsDir: f.TempDir(),
	}
	srv := api.New(cfg, st, auth.NewCaptureSender(), api.WithAuthRateLimits(generousLimits()))
	ts := httptest.NewServer(srv.Handler(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUpgradeRequired) }))
	f.Cleanup(ts.Close)
	e := &fuzzEnv{url: ts.URL}
	tokens := auth.NewTokens(cfg.JWTSecret, time.Hour, time.Hour)
	mk := func(email, tag string) (string, string) {
		u, err := st.CreateUser(ctx, email)
		if err != nil {
			f.Fatal(err)
		}
		if _, err := st.CompleteProfile(ctx, u.ID, email, tag); err != nil {
			f.Fatal(err)
		}
		sess, err := st.CreateSession(ctx, u.ID, "fuzz", []byte{0})
		if err != nil {
			f.Fatal(err)
		}
		pair, err := tokens.NewPair(u.ID, sess.ID)
		if err != nil {
			f.Fatal(err)
		}
		return pair.AccessToken, u.ID
	}
	ta, ida := mk("fuzz-a@example.org", "fuzza#0001")
	tb, idb := mk("fuzz-b@example.org", "fuzzb#0002")
	for _, c := range []struct{ tok, to string }{{ta, idb}, {tb, ida}} {
		if code, b := e.do("POST", "/api/v1/contacts", []byte(fmt.Sprintf(`{"userId":%q}`, c.to)), c.tok); code >= 300 {
			f.Fatalf("contact: %d %s", code, b)
		}
	}
	code, out := e.do("POST", "/api/v1/chats", []byte(fmt.Sprintf(`{"userId":%q}`, idb)), ta)
	if code >= 300 {
		f.Fatalf("chat: %d %s", code, out)
	}
	var chat struct{ Chat struct{ ID string } }
	if err := jsonUnmarshal(out, &chat); err != nil || chat.Chat.ID == "" {
		f.Fatalf("chat id: %v %s", err, out)
	}
	e.token, e.chatID = ta, chat.Chat.ID
	return e
}

func FuzzSendMessageBody(f *testing.F) {
	e := newFuzzEnv(f)
	for _, s := range []string{
		`{"clientNonce":"n1","text":"hello"}`,
		`{"clientNonce":"n2","text":""}`,
		`{"clientNonce":"","text":"x"}`,
		`{"clientNonce":"n3","attachmentIds":["a","b","c","d","e","f","g","h","i","j","k"]}`,
		`{"clientNonce":"n4","text":null,"replyToMessageId":"x"}`,
		`{"clientNonce":5,"text":["x"]}`,
		`{"clientNonce":"n5","text":"\u0000\ud800 mixed \u202e"}`,
		`[]`, `null`, `"x"`, `{`, ``,
	} {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, body []byte) {
		if code, out := e.do("POST", "/api/v1/chats/"+e.chatID+"/messages", body, e.token); code >= 500 {
			t.Fatalf("send message answered %d for %q: %s", code, body, out)
		}
	})
}

func FuzzIdentityKeyBody(f *testing.F) {
	e := newFuzzEnv(f)
	for _, s := range []string{
		fmt.Sprintf(`{"keyId":"k1","publicKey":%q,"label":"phone"}`, keyFor(1)),
		`{"keyId":"","publicKey":"x"}`,
		`{"keyId":"k","publicKey":"!!!"}`,
		`{"keyId":"` + string(make([]byte, 80)) + `","publicKey":"AAAA"}`,
		`{"keyId":"k","publicKey":null,"label":5}`,
		`[]`, `null`, `{`,
	} {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, body []byte) {
		if code, out := e.do("PUT", "/api/v1/users/me/identity-keys", body, e.token); code >= 500 {
			t.Fatalf("identity key answered %d for %q: %s", code, body, out)
		}
	})
}

func FuzzSignInBodies(f *testing.F) {
	e := newFuzzEnv(f)
	for _, s := range []string{
		`{"email":"a@example.org","inviteCode":"X"}`,
		`{"email":"a@example.org","code":"123456","challengeId":"c","deviceName":"d"}`,
		`{"email":"not an email"}`,
		`{"email":"a@example.org","code":"12345","challengeId":"","deviceName":""}`,
		`{"email":5,"code":[1]}`,
		`[]`, `null`, `{`,
	} {
		f.Add([]byte(s), true)
		f.Add([]byte(s), false)
	}
	f.Fuzz(func(t *testing.T, body []byte, verify bool) {
		path := "/api/v1/auth/otp/request"
		if verify {
			path = "/api/v1/auth/otp/verify"
		}
		if code, out := e.do("POST", path, body, ""); code >= 500 {
			t.Fatalf("%s answered %d for %q: %s", path, code, body, out)
		}
	})
}

func jsonUnmarshal(b []byte, v any) error { return json.Unmarshal(b, v) }
