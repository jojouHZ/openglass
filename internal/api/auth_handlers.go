// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jojouHZ/openglass/internal/auth"
	"github.com/jojouHZ/openglass/internal/store"
)

var emailRe = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)
var tagRe = regexp.MustCompile(`^[^\s#]{1,32}#[0-9]{1,5}$`)

type otpRequestBody struct {
	Email      string `json:"email"`
	InviteCode string `json:"inviteCode"`
}

func (s *Server) requestOtp(w http.ResponseWriter, r *http.Request) {
	var body otpRequestBody
	if err := decode(r, &body); err != nil || !emailRe.MatchString(body.Email) {
		badRequest(w, "Invalid email", map[string]any{"email": "invalid"})
		return
	}
	email := strings.ToLower(body.Email)

	// per (email, client) bucket: one client cannot spend an address's budget
	// and lock its owner out; the per-IP bucket (middleware) bounds the flood
	requester := s.requesterKey(r)
	if wait, ok := s.otpRequestMail.allow("mail|" + email + "|" + requester); !ok {
		rateLimited(w, wait)
		return
	}

	// unknown email → invite gates account creation (contract: invite is
	// validated here but consumed only at successful verifyOtp)
	_, uerr := s.store.UserByEmail(r.Context(), email)
	if uerr != nil && !errors.Is(uerr, store.ErrNotFound) {
		writeErrorFromErr(w, uerr) // store failure must not bypass the invite gate
		return
	}
	if errors.Is(uerr, store.ErrNotFound) {
		if body.InviteCode == "" {
			writeErr(w, http.StatusForbidden, "invite_required",
				"Invite code required to register", nil)
			return
		}
		ok, err := s.store.InviteValid(r.Context(), body.InviteCode)
		if err != nil {
			writeErrorFromErr(w, err)
			return
		}
		if !ok {
			writeErr(w, http.StatusForbidden, "invite_invalid",
				"Invite code is invalid or already used", nil)
			return
		}
	}

	// resend cooldown — contract constant 60 s, per requesting client, so a
	// stranger's request never puts the owner on cooldown
	active, err := s.store.ActiveOtpsForEmail(r.Context(), email)
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	for _, prev := range active {
		if prev.Requester == requester {
			if wait := time.Until(prev.NextResendAt); wait > 0 {
				w.Header().Set("Retry-After", itoa(int(wait.Seconds())+1))
				writeErr(w, http.StatusTooManyRequests, "otp_cooldown",
					"Wait before requesting a new code",
					map[string]any{"resendAvailableInS": int(wait.Seconds()) + 1})
				return
			}
		}
	}
	// a flood must not evict codes already sent to the owner: at the cap new
	// requests are refused until the oldest active code expires
	if len(active) >= maxActiveOtps {
		wait := time.Until(active[0].ExpiresAt)
		w.Header().Set("Retry-After", itoa(int(wait.Seconds())+1))
		writeErr(w, http.StatusTooManyRequests, "otp_busy",
			"Too many pending codes for this address, try again later",
			map[string]any{"resendAvailableInS": int(wait.Seconds()) + 1})
		return
	}

	code, hash, err := auth.Generate()
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	now := time.Now()
	challengeID, err := newChallengeID()
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	rec := &store.OtpRecord{
		ID:           challengeID,
		Requester:    requester,
		Email:        email,
		CodeHash:     hash,
		AttemptsLeft: s.cfg.OtpMaxAttempts,
		ExpiresAt:    now.Add(s.cfg.OtpTTL),
		NextResendAt: now.Add(s.cfg.OtpResendCooldown),
	}
	if body.InviteCode != "" {
		rec.InviteCode = &body.InviteCode
	}
	if err := s.store.SaveOtp(r.Context(), rec); err != nil {
		writeErrorFromErr(w, err)
		return
	}
	if err := s.sender.SendOtp(r.Context(), email, code); err != nil {
		writeErrorFromErr(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"challengeId":        challengeID,
		"otpExpiresInS":      int(s.cfg.OtpTTL.Seconds()),
		"resendAvailableInS": int(s.cfg.OtpResendCooldown.Seconds()),
	})
}

// maxActiveOtps caps simultaneously valid codes for one address.
const maxActiveOtps = 5

// requesterKey identifies the requesting client without keeping its address.
func (s *Server) requesterKey(r *http.Request) string {
	sum := sha256.Sum256([]byte(s.clientIP(r)))
	return hex.EncodeToString(sum[:8])
}

func newChallengeID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

type otpVerifyBody struct {
	Email       string `json:"email"`
	Code        string `json:"code"`
	ChallengeID string `json:"challengeId"`
	DeviceName  string `json:"deviceName"`
}

func (s *Server) verifyOtp(w http.ResponseWriter, r *http.Request) {
	var body otpVerifyBody
	if err := decode(r, &body); err != nil || !emailRe.MatchString(body.Email) ||
		len(body.Code) != 6 || body.DeviceName == "" || body.ChallengeID == "" {
		badRequest(w, "email, challengeId, 6-digit code and deviceName are required",
			map[string]any{"email": "valid", "challengeId": "required", "code": "6 digits", "deviceName": "required"})
		return
	}
	email := strings.ToLower(body.Email)

	// the challenge, not the address, owns the attempts counter; an unknown,
	// expired or foreign challenge looks the same
	rec, err := s.store.OtpByID(r.Context(), body.ChallengeID)
	if errors.Is(err, store.ErrNotFound) || (err == nil && (rec.Email != email || time.Now().After(rec.ExpiresAt))) {
		if err == nil {
			_ = s.store.DeleteOtp(r.Context(), rec.ID)
		}
		writeErr(w, http.StatusForbidden, "otp_expired",
			"Code expired, request a new one", nil)
		return
	}
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	if rec.AttemptsLeft <= 0 {
		// exhausted — force a fresh request rather than reporting
		// attemptsLeft:-1 through otp_invalid
		_ = s.store.DeleteOtp(r.Context(), rec.ID)
		writeErr(w, http.StatusForbidden, "otp_expired",
			"Too many attempts, request a new code", nil)
		return
	}
	if !auth.Verify(body.Code, rec.CodeHash) && !s.cfg.DemoOTPFor(email, body.Code) {
		left, _ := s.store.DecrementOtpAttempts(r.Context(), rec.ID)
		if left <= 0 {
			_ = s.store.DeleteOtp(r.Context(), rec.ID)
		}
		writeErr(w, http.StatusForbidden, "otp_invalid", "Wrong code",
			map[string]any{"attemptsLeft": left})
		return
	}
	// a successful sign-in consumes every pending code of the address
	_ = s.store.DeleteOtpsForEmail(r.Context(), email)

	// consume the pending invite — only now, per contract
	if rec.InviteCode != nil {
		if err := s.store.ConsumeInvite(r.Context(), *rec.InviteCode); err != nil {
			writeErr(w, http.StatusForbidden, "invite_invalid",
				"Invite code is invalid or already used", nil)
			return
		}
	}

	user, err := s.store.UserByEmail(r.Context(), email)
	if errors.Is(err, store.ErrNotFound) {
		user, err = s.store.CreateUser(r.Context(), email)
	}
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}

	pair, err := s.issueSession(r, user.ID, body.DeviceName)
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	resp := map[string]any{
		"needsProfile":          user.Tag == "",
		"accessToken":           pair.AccessToken,
		"accessTokenExpiresInS": pair.AccessTokenExpiresInS,
		"refreshToken":          pair.RefreshToken,
	}
	if user.Tag != "" {
		resp["user"] = userJSON(user)
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) issueSession(r *http.Request, userID, deviceName string) (*auth.TokenPair, error) {
	sess, err := s.store.CreateSession(r.Context(), userID, deviceName, []byte{0})
	if err != nil {
		return nil, err
	}
	pair, err := s.tokens.NewPair(userID, sess.ID)
	if err != nil {
		return nil, err
	}
	hash := sha256.Sum256([]byte(pair.RefreshToken))
	if err := s.store.RotateSessionRefresh(r.Context(), sess.ID, hash[:]); err != nil {
		return nil, err
	}
	return pair, nil
}

type completeProfileBody struct {
	DisplayName  string `json:"displayName"`
	RequestedTag string `json:"requestedTag"`
}

func (s *Server) completeProfile(w http.ResponseWriter, r *http.Request) {
	var body completeProfileBody
	if err := decode(r, &body); err != nil ||
		len(strings.TrimSpace(body.DisplayName)) == 0 || len(body.DisplayName) > 64 {
		badRequest(w, "displayName 1..64 chars", map[string]any{"displayName": "required"})
		return
	}

	me, err := s.store.UserByID(r.Context(), userID(r))
	if err != nil {
		unauthorized(w)
		return
	}
	if me.Tag != "" {
		conflict(w, "Profile already exists", nil)
		return
	}

	// candidate tag: explicit request, else display-name prefix — both
	// must satisfy the contract's `name#NNNN` shape before the bind.
	prefix := slug(body.DisplayName)
	candidate := body.RequestedTag
	if candidate == "" {
		candidate = auth.TagFromName(prefix)
	} else if !tagRe.MatchString(candidate) {
		candidate = auth.TagFromName(slug(candidate))
	}

	taken, err := s.store.TagExists(r.Context(), candidate)
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	if taken {
		writeErr(w, http.StatusConflict, "tag_taken",
			"Tag is taken, pick a suggestion",
			map[string]any{"tagSuggestions": auth.SuggestTagVariants(prefix)})
		return
	}

	user, err := s.store.CompleteProfile(r.Context(), me.ID, body.DisplayName, candidate)
	if errors.Is(err, store.ErrConflict) {
		writeErr(w, http.StatusConflict, "tag_taken",
			"Tag is taken, pick a suggestion",
			map[string]any{"tagSuggestions": auth.SuggestTagVariants(prefix)})
		return
	}
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	s.emitUserUpdated(r.Context(), user)
	writeJSON(w, http.StatusOK, map[string]any{"user": userJSON(user)})
}

// emitUserUpdated — profile change is broadcast to mutual contacts only
// (contract: user.updated refreshes their caches; strangers never learn).
func (s *Server) emitUserUpdated(ctx context.Context, u *store.User) {
	mutuals, err := s.chats.MutualContactIDs(ctx, u.ID)
	if err == nil && len(mutuals) > 0 {
		s.emitToUsers(mutuals, "user.updated", map[string]any{"user": userJSON(u)})
	}
}

type refreshBody struct {
	RefreshToken string `json:"refreshToken"`
}

func (s *Server) refreshTokens(w http.ResponseWriter, r *http.Request) {
	var body refreshBody
	if err := decode(r, &body); err != nil || body.RefreshToken == "" {
		badRequest(w, "refreshToken required", map[string]any{"refreshToken": "required"})
		return
	}
	hash := sha256.Sum256([]byte(body.RefreshToken))
	sess, revoked, err := s.store.SessionByRefreshHash(r.Context(), hash[:])
	if err != nil || revoked {
		// reuse of a rotated/revoked token → whole session already dead
		unauthorized(w)
		return
	}
	if time.Since(sess.CreatedAt) > s.tokens.RefreshExpiry() {
		_ = s.store.RevokeSession(r.Context(), sess.ID)
		unauthorized(w)
		return
	}
	pair, err := s.tokens.NewPair(sess.UserID, sess.ID)
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	newHash := sha256.Sum256([]byte(pair.RefreshToken))
	if err := s.store.RotateSessionRefresh(r.Context(), sess.ID, newHash[:]); err != nil {
		writeErrorFromErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"accessToken":           pair.AccessToken,
		"accessTokenExpiresInS": pair.AccessTokenExpiresInS,
		"refreshToken":          pair.RefreshToken,
	})
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	_ = s.store.RevokeSession(r.Context(), sessionID(r))
	s.revokeSessionConns(sessionID(r)) // live conns get session.revoked + close
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) listSessions(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListSessions(r.Context(), userID(r), sessionID(r))
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	out := make([]map[string]any, 0, len(list))
	for _, sess := range list {
		out = append(out, map[string]any{
			"id":         sess.ID,
			"deviceName": sess.DeviceName,
			"createdAt":  sess.CreatedAt.UTC().Format(time.RFC3339),
			"lastSeenAt": sess.LastSeenAt.UTC().Format(time.RFC3339),
			"current":    sess.ID == sessionID(r),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": out})
}

func (s *Server) revokeSession(w http.ResponseWriter, r *http.Request) {
	sid := r.PathValue("sessionId")
	// only the owner's sessions are visible — anything else is not_found
	list, err := s.store.ListSessions(r.Context(), userID(r), "")
	if err != nil {
		writeErrorFromErr(w, err)
		return
	}
	owned := false
	for _, sess := range list {
		if sess.ID == sid {
			owned = true
			break
		}
	}
	if !owned {
		notFound(w)
		return
	}
	if err := s.store.RevokeSession(r.Context(), sid); err != nil {
		notFound(w)
		return
	}
	s.revokeSessionConns(sid)
	w.WriteHeader(http.StatusNoContent)
}

func itoa(i int) string { return strconv.Itoa(i) }

var nonAlnum = regexp.MustCompile(`[^a-z0-9]+`)

func slug(s string) string {
	slugged := strings.Trim(nonAlnum.ReplaceAllString(strings.ToLower(s), ""), "")
	if slugged == "" {
		return "user"
	}
	if len(slugged) > 24 {
		slugged = slugged[:24]
	}
	return slugged
}
