-- Login codes become independent challenges: an address may have several
-- active codes, each with its own attempts counter, bound to a challenge id
-- only the requester receives. Pending codes are 10-minute ephemera, so the
-- table is rebuilt instead of migrated.
DROP TABLE IF EXISTS otp_codes;

CREATE TABLE otp_codes (
    id              text PRIMARY KEY,       -- random challenge id
    email           citext NOT NULL,
    requester       text NOT NULL,          -- hash of the requesting client (resend cooldown)
    code_hash       text NOT NULL,          -- Argon2id — never store plaintext
    attempts_left   int  NOT NULL,
    expires_at      timestamptz NOT NULL,
    next_resend_at  timestamptz NOT NULL,   -- contract cooldown: now + 60s, per requester
    invite_code     text,                   -- pending invite, consumed on verify
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX otp_codes_email_idx ON otp_codes (email);
