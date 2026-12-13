// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// R1.1 — authorization matrix. Every route of the public API is accounted for
// here: without a token it answers 401, and a resource the caller has no
// access to answers 404 (existence is never revealed) or 403 where the caller
// is a member lacking the right. A new route without an entry fails
// TestAuthz_EveryRouteIsAccountedFor, so an open endpoint cannot slip in.

var serverRouteRe = regexp.MustCompile(`v1\.HandleFunc\("([A-Z]+) ([^"]+)"`)

// public routes: reachable without a token (their own limits and validation apply)
var publicRoutes = map[string]bool{
	"GET /healthz":           true,
	"POST /auth/otp/request": true,
	"POST /auth/otp/verify":  true,
	"POST /auth/refresh":     true,
}

// transport routes: protected by their own handshake, not by the bearer middleware
var transportRoutes = map[string]bool{
	"GET /ws":    true,
	"GET /relay": true,
}

func serverRoutes(t *testing.T) []string {
	t.Helper()
	src, err := os.ReadFile("server.go")
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, m := range serverRouteRe.FindAllStringSubmatch(string(src), -1) {
		out = append(out, m[1]+" "+m[2])
	}
	sort.Strings(out)
	return out
}

// protectedRoutes lists every bearer-protected route the matrix knows. Keep in
// sync with server.go (the guard test enforces it).
var protectedRoutes = []string{
	"POST /auth/profile", "POST /auth/logout", "GET /auth/sessions", "DELETE /auth/sessions/{sessionId}",
	"GET /users/me", "PATCH /users/me", "GET /users/search", "GET /users/{userId}",
	"PUT /users/me/identity-keys", "GET /users/me/identity-keys", "GET /users/{userId}/identity-keys",
	"DELETE /users/me/identity-keys/{keyId}",
	"GET /contacts", "POST /contacts", "GET /contacts/requests",
	"POST /contacts/requests/{userId}/accept", "POST /contacts/requests/{userId}/decline",
	"DELETE /contacts/requests/{userId}", "DELETE /contacts/{userId}",
	"GET /chats", "POST /chats", "GET /chats/{chatId}", "POST /chats/{chatId}/pin",
	"GET /chats/{chatId}/messages", "POST /chats/{chatId}/messages", "POST /chats/{chatId}/read",
	"POST /chats/{chatId}/attachments", "GET /attachments/{attachmentId}",
	"PATCH /messages/{messageId}", "DELETE /messages/{messageId}", "POST /messages/{messageId}/pin",
	"POST /groups", "PATCH /groups/{chatId}", "POST /groups/{chatId}/members",
	"DELETE /groups/{chatId}/members/{userId}", "PATCH /groups/{chatId}/members/{userId}",
	"POST /groups/{chatId}/ownership",
	"GET /group-invites", "POST /group-invites/{chatId}/accept", "POST /group-invites/{chatId}/decline",
	"POST /reports",
}

func TestAuthz_EveryRouteIsAccountedFor(t *testing.T) {
	known := map[string]bool{}
	for _, r := range protectedRoutes {
		known[r] = true
	}
	for r := range publicRoutes {
		known[r] = true
	}
	for r := range transportRoutes {
		known[r] = true
	}
	live := map[string]bool{}
	for _, r := range serverRoutes(t) {
		live[r] = true
		if !known[r] {
			t.Errorf("route %q is not in the authorization matrix (add it to protectedRoutes, publicRoutes or transportRoutes)", r)
		}
	}
	for r := range known {
		if !live[r] {
			t.Errorf("matrix lists %q but server.go no longer registers it", r)
		}
	}
}

var placeholderRe = regexp.MustCompile(`\{[a-zA-Z]+\}`)

func fill(path string) string {
	return placeholderRe.ReplaceAllString(path, "00000000-0000-4000-8000-000000000000")
}

func rawCall(t *testing.T, ts *httptest.Server, method, path, body, tok string) int {
	t.Helper()
	req, err := http.NewRequest(method, ts.URL+"/api/v1"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode
}

func TestAuthz_NoTokenIs401(t *testing.T) {
	ts, _, _ := newServer(t)
	for _, r := range protectedRoutes {
		method, path, _ := strings.Cut(r, " ")
		if code := rawCall(t, ts, method, fill(path), "{}", ""); code != http.StatusUnauthorized {
			t.Errorf("%s without a token answered %d, want 401", r, code)
		}
		// a malformed bearer is no better than none
		if code := rawCall(t, ts, method, fill(path), "{}", "not-a-jwt"); code != http.StatusUnauthorized {
			t.Errorf("%s with a malformed token answered %d, want 401", r, code)
		}
	}
}

// authzCase: who calls which route on whose resource, and what must come back.
type authzCase struct {
	who    string // "outsider" (C), "member" (B)
	route  string
	path   string
	body   string
	expect int
}

func TestAuthz_ForeignResourcesAndRights(t *testing.T) {
	ts, st, sender := newServer(t)
	aTok, aID := mkUser(t, ts, st, sender, "owner@x.io", "owner#0001")
	bTok, bID := mkUser(t, ts, st, sender, "member@x.io", "member#0002")
	cTok, cID := mkUser(t, ts, st, sender, "outsider@x.io", "outsider#0003")
	befriend(t, ts, aTok, bTok, aID, bID)
	chat := directChat(t, ts, aTok, bID)
	code, body := send(t, ts, chat, aTok, "hello")
	if code != 201 {
		t.Fatalf("send: %d %v", code, body)
	}
	msg := body["message"].(map[string]any)["id"].(string)
	code, up := upload(t, ts, chat, aTok, "a.txt", []byte("x"))
	if code != 201 {
		t.Fatalf("upload: %d %v", code, up)
	}
	att := up["attachment"].(map[string]any)["id"].(string)

	code, g := post(t, ts, "/api/v1/groups", fmt.Sprintf(`{"title":"crew","memberIds":[%q]}`, bID), aTok)
	if code != 201 {
		t.Fatalf("group: %d %v", code, g)
	}
	grp := g["chat"].(map[string]any)["id"].(string)
	if code, b := post(t, ts, "/api/v1/group-invites/"+grp+"/accept", `{}`, bTok); code >= 300 {
		t.Fatalf("accept invite: %d %v", code, b)
	}

	tokens := map[string]string{"outsider": cTok, "member": bTok}
	nonce := `{"clientNonce":"z1","text":"x"}`
	cases := []authzCase{
		// an outsider never learns that a chat, message or file exists
		{"outsider", "GET", "/chats/" + chat, "", 404},
		{"outsider", "POST", "/chats/" + chat + "/pin", `{"pinned":true}`, 404},
		{"outsider", "GET", "/chats/" + chat + "/messages", "", 404},
		{"outsider", "POST", "/chats/" + chat + "/messages", nonce, 404},
		{"outsider", "POST", "/chats/" + chat + "/read", `{"upToSeq":1}`, 404},
		{"outsider", "PATCH", "/messages/" + msg, `{"text":"hijack"}`, 404},
		{"outsider", "DELETE", "/messages/" + msg, "", 404},
		{"outsider", "POST", "/messages/" + msg + "/pin", `{"pinned":true}`, 404},
		{"outsider", "GET", "/attachments/" + att, "", 404},
		{"outsider", "GET", "/chats/" + grp, "", 404},
		{"outsider", "GET", "/chats/" + grp + "/messages", "", 404},
		{"outsider", "POST", "/chats/" + grp + "/messages", nonce, 404},
		{"outsider", "PATCH", "/groups/" + grp, `{"title":"mine"}`, 404},
		{"outsider", "POST", "/groups/" + grp + "/members", fmt.Sprintf(`{"memberIds":[%q]}`, cID), 404},
		{"outsider", "DELETE", "/groups/" + grp + "/members/" + bID, "", 404},
		{"outsider", "PATCH", "/groups/" + grp + "/members/" + bID, `{"rights":{"pinMessages":true}}`, 404},
		{"outsider", "POST", "/groups/" + grp + "/ownership", fmt.Sprintf(`{"newOwnerId":%q}`, cID), 404},
		{"outsider", "POST", "/group-invites/" + grp + "/accept", `{}`, 404},
		{"outsider", "POST", "/group-invites/" + grp + "/decline", `{}`, 404},
		// a plain member does not get the owner's powers
		{"member", "PATCH", "/groups/" + grp, `{"title":"mine"}`, 403},
		{"member", "DELETE", "/groups/" + grp + "/members/" + aID, "", 403},
		{"member", "PATCH", "/groups/" + grp + "/members/" + bID, `{"rights":{"pinMessages":true,"editInfo":true}}`, 403},
		{"member", "POST", "/groups/" + grp + "/ownership", fmt.Sprintf(`{"newOwnerId":%q}`, bID), 403},
		// nobody edits or removes another person's message in a direct chat
		{"member", "PATCH", "/messages/" + msg, `{"text":"forged"}`, 403},
		{"member", "DELETE", "/messages/" + msg, "", 403},
		// no relationship, no request: nothing to act on
		{"outsider", "DELETE", "/contacts/" + aID, "", 404},
		{"outsider", "POST", "/contacts/requests/" + aID + "/accept", `{}`, 404},
		{"outsider", "POST", "/contacts/requests/" + aID + "/decline", `{}`, 404},
		{"outsider", "DELETE", "/contacts/requests/" + aID, "", 404},
		// the key directory is for mutual contacts only
		{"outsider", "GET", "/users/" + aID + "/identity-keys", "", 404},
		{"outsider", "GET", "/users/00000000-0000-4000-8000-000000000000", "", 404},
		// a chat with someone who is not a contact cannot be opened
		{"outsider", "POST", "/chats", fmt.Sprintf(`{"userId":%q}`, aID), 403},
	}
	// sessions: nobody revokes a session that is not theirs
	var bSess string
	if code, b := get(t, ts, "/api/v1/auth/sessions", bTok); code == 200 {
		if list, ok := b["sessions"].([]any); ok && len(list) > 0 {
			bSess = list[0].(map[string]any)["id"].(string)
		}
	}
	if bSess != "" {
		cases = append(cases, authzCase{"outsider", "DELETE", "/auth/sessions/" + bSess, "", 404})
	}

	var deviations []string
	for _, c := range cases {
		got := rawCall(t, ts, c.route, c.path, c.body, tokens[c.who])
		if got != c.expect {
			deviations = append(deviations, fmt.Sprintf("%-8s %-6s %s -> %d (want %d)", c.who, c.route, c.path, got, c.expect))
		}
	}
	for _, d := range deviations {
		if reason, known := knownDeviations[strings.Fields(d)[2]+" "+strings.Fields(d)[1]]; known {
			t.Logf("known deviation (%s): %s", reason, d)
			continue
		}
		t.Errorf("authorization deviation: %s", d)
	}
}

// knownDeviations records findings of review R1.1 that are written down, not
// fixed yet. Key: "<path with ids> <METHOD>"; ids vary per run so matching is by
// the printed path of the case — see the review notes for the fix plan.
var knownDeviations = map[string]string{}
