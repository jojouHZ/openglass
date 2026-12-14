// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api_test

import (
	"fmt"
	"net/http"
	"testing"
)

// R1.4 guards for attachments: a staged upload binds only to its uploader's
// own send in its own chat, downloads stay member-only with safe headers.
func TestAttachments_BindingAndAccessRules(t *testing.T) {
	ts, st, sender := newServer(t)
	aTok, aID := mkUser(t, ts, st, sender, "at1@x.io", "at1#0001")
	bTok, bID := mkUser(t, ts, st, sender, "at2@x.io", "at2#0002")
	cTok, cID := mkUser(t, ts, st, sender, "at3@x.io", "at3#0003")
	befriend(t, ts, aTok, bTok, aID, bID)
	befriend(t, ts, aTok, cTok, aID, cID)
	ab := directChat(t, ts, aTok, bID)
	ac := directChat(t, ts, aTok, cID)

	code, up := upload(t, ts, ab, aTok, "../../evil.html", []byte("<script>alert(1)</script>"))
	if code != 201 {
		t.Fatalf("upload: %d %v", code, up)
	}
	att := up["attachment"].(map[string]any)
	attID := att["id"].(string)
	if n := att["fileName"]; n != "evil.html" {
		t.Errorf("path parts must be stripped from the file name, got %v", n)
	}

	// another member of the same chat cannot bind A's staged upload
	body := fmt.Sprintf(`{"clientNonce":"x1","text":"steal","attachmentIds":[%q]}`, attID)
	if c, _ := post(t, ts, "/api/v1/chats/"+ab+"/messages", body, bTok); c != 400 {
		t.Errorf("binding someone else's upload: got %d, want 400", c)
	}
	// the uploader cannot bind it into a different chat
	if c, _ := post(t, ts, "/api/v1/chats/"+ac+"/messages", body, aTok); c != 400 {
		t.Errorf("binding into another chat: got %d, want 400", c)
	}
	// a chat outsider gets 404 on download, a member gets a forced download
	if c := rawCall(t, ts, "GET", "/attachments/"+attID, "", cTok); c != 404 {
		t.Errorf("outsider download: got %d, want 404", c)
	}
	req, _ := newGet(ts.URL+"/api/v1/attachments/"+attID, bTok)
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != 200 {
		t.Fatalf("member download: %d", resp.StatusCode)
	}
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("nosniff missing: %q", got)
	}
	if d := resp.Header.Get("Content-Disposition"); len(d) < 10 || d[:10] != "attachment" {
		t.Errorf("must force download, got %q", d)
	}
}

func newGet(url, tok string) (*http.Request, error) {
	req, err := http.NewRequest("GET", url, nil)
	if err == nil {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	return req, err
}
