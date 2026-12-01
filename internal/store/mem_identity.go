// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package store

import (
	"context"
	"sort"
	"time"
)

func (m *Mem) PutIdentityKey(_ context.Context, userID, sessionID, keyID, publicKey, label string) (*IdentityKey, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.identityKeys == nil {
		m.identityKeys = map[string]map[string]*identityKeyRow{}
	}
	keys := m.identityKeys[userID]
	if keys == nil {
		keys = map[string]*identityKeyRow{}
		m.identityKeys[userID] = keys
	}
	if row, ok := keys[keyID]; ok {
		if row.k.PublicKey != publicKey {
			return nil, ErrConflict
		}
		row.revokedAt = nil // re-publish of the same key is idempotent
		row.k.Label = label
		row.sessionID, row.lastSeen = sessionID, time.Now()
		m.trimIdentityKeys(keys)
		return &row.k, nil
	}
	now := time.Now()
	k := IdentityKey{KeyID: keyID, PublicKey: publicKey, Label: label, CreatedAt: now}
	keys[keyID] = &identityKeyRow{k: k, sessionID: sessionID, lastSeen: now}
	m.trimIdentityKeys(keys)
	return &k, nil
}

// trimIdentityKeys revokes the least recently seen active keys beyond the cap.
func (m *Mem) trimIdentityKeys(keys map[string]*identityKeyRow) {
	active := []*identityKeyRow{}
	for _, row := range keys {
		if !row.revoked() {
			active = append(active, row)
		}
	}
	if len(active) <= MaxActiveIdentityKeys {
		return
	}
	sort.Slice(active, func(i, j int) bool { return active[i].lastSeen.After(active[j].lastSeen) })
	now := time.Now()
	for _, row := range active[MaxActiveIdentityKeys:] {
		row.revokedAt = &now
	}
}

func (m *Mem) GCIdentityKeys(_ context.Context, idle, retain time.Duration) (revoked, deleted int, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	for _, keys := range m.identityKeys {
		for id, row := range keys {
			switch {
			case row.revoked() && now.Sub(*row.revokedAt) > retain:
				delete(keys, id)
				deleted++
			case !row.revoked() && (now.Sub(row.lastSeen) > idle || m.sessionGone(row.sessionID)):
				row.revokedAt = &now
				revoked++
			}
		}
	}
	return revoked, deleted, nil
}

// sessionGone — the key's session is revoked or missing (legacy keys have none).
func (m *Mem) sessionGone(sessionID string) bool {
	if sessionID == "" {
		return true
	}
	s, ok := m.sessions[sessionID]
	return !ok || s.revokedAt != nil
}

func (m *Mem) ListIdentityKeys(_ context.Context, userID string) ([]IdentityKey, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []IdentityKey{}
	for _, row := range m.identityKeys[userID] {
		if !row.revoked() {
			out = append(out, row.k)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
	return out, nil
}

func (m *Mem) RevokeIdentityKey(_ context.Context, userID, keyID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	row, ok := m.identityKeys[userID][keyID]
	if !ok || row.revoked() {
		return ErrNotFound
	}
	now := time.Now()
	row.revokedAt = &now
	return nil
}
