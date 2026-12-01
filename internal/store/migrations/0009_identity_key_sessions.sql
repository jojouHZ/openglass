-- Copyright (C) 2025 OpenGlass contributors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A device identity key lives as long as the session that published it:
-- RevokeSession revokes its keys, housekeeping revokes idle ones and deletes
-- long-revoked rows. last_seen_at is refreshed on every publish.
ALTER TABLE device_identity_keys
    ADD COLUMN session_id   uuid REFERENCES sessions(id) ON DELETE SET NULL,
    ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX device_identity_keys_session ON device_identity_keys (session_id);

-- Keys published before this migration cannot be tied to a session. Revoke
-- them; a device that is still in use republishes the same key on its next
-- start (same key id and public key revives the row) and is bound then.
UPDATE device_identity_keys SET revoked_at = now() WHERE revoked_at IS NULL;
