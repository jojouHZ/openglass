# Error Model — OpenGlass Public API

Part of the API contract (`docs/dev/frontend-first-development.md`).
Both `MockApiClient` and the Go backend must return exactly this shape.

## Envelope

Every non-2xx response body is:

```json
{
  "error": {
    "code": "invite_invalid",
    "message": "Invite code is invalid or already used",
    "details": { "resendAvailableInS": 42 }
  }
}
```

- `code` — stable machine-readable string from the catalog below.
  Clients switch on `code`, never on `message` or HTTP status alone.
- `message` — human-readable English, safe to display (server-written;
  UI may override with localized strings keyed by `code`).
- `details` — optional, code-specific extra data.

## Codes

| code | HTTP | meaning | typical UI handling |
|------|-----:|---------|---------------------|
| `validation_failed` | 400 | field-level validation failed; `details.fields` lists them | inline form errors |
| `invite_required` | 403 | email unknown and no invite supplied — invite gates account *creation*, returning users log in without one | S1 show invite field |
| `invite_invalid` | 403 | invite code wrong or consumed | S1 inline error |
| `otp_invalid` | 403 | wrong code | S2 inline error, attempts counter |
| `otp_expired` | 403 | code expired | S2 resend prompt |
| `otp_cooldown` | 429 | resend too soon for this client; `details.resendAvailableInS` | disable resend, countdown |
| `otp_busy` | 429 | five codes for the address are already pending; `details.resendAvailableInS` | show "try again later" |
| `tag_taken` | 409 | requested tag taken; response carries `tagSuggestions` alongside `error` | S3 suggestion list |
| `unauthorized` | 401 | missing/expired access token | silent refresh → retry; else S1 |
| `forbidden` | 403 | authenticated, action not allowed (not mutual, missing group right, or `details.reason: not_contacts` — sending in a direct chat after the pair stopped being contacts) | toast/disabled action |
| `not_found` | 404 | resource absent or invisible | empty state |
| `conflict` | 409 | duplicate state (e.g. already in contacts) | idempotent UI, refresh |
| `too_large` | 413 | attachment over limit (also HTTP body cap) | composer error |
| `internal` / `internal_error` | 500 | server fault | generic error screen |
| `rate_limited` | 429 | auth-endpoint IP/email bucket or per-user contact-request bucket tripped; `Retry-After` header + `details.retryAfterS` | backoff + toast |

## WS close codes

Realtime channel uses standard WS close codes plus:

| code | meaning | client action |
|-----:|---------|---------------|
| `4401` | bad/expired access token, non-auth first frame, **or** `session.revoked` | refresh + reconnect on token fail; log out to S1 if a `session.revoked` event preceded it |
| `4408` | no `auth` frame within 5 s | reconnect and send auth promptly |

(The contract reserves `4403` for an explicit revoked-session close and
`4429` for connection rate limiting; the hub currently uses `4401` for
revocation and does not rate-limit connects.)

## Constants

Values the mock and backend must share:

| constant | value | where used |
|----------|------:|-----------|
| `OTP_LENGTH` | 6 digits | S2 |
| `OTP_TTL_S` | 600 | S2 expiry |
| `OTP_RESEND_COOLDOWN_S` | 60 | S2 resend |
| `OTP_MAX_ATTEMPTS` | 5 | S2 lockout → code deleted, further verifies get `otp_expired` ("Too many attempts") |
| `OTP_MAX_ACTIVE` | 5 | simultaneously valid codes per address (`otp_busy` beyond) |
| `ACCESS_TOKEN_TTL_S` | 900 | refresh flow |
| `MESSAGE_MAX_LEN` | 8192 | composer |
| `ATTACHMENT_MAX_BYTES` | 25 MiB | composer |
| `ATTACHMENTS_PER_MESSAGE` | 10 | composer |
| `WS_PING_INTERVAL_S` | 30 | client heartbeat |
| `WS_IDLE_TIMEOUT_S` | 90 | server drop |
| `WS_REPLAY_RING` | 256 events | per-session in-memory replay ring (`ReplayCap`) |
| `WS_SESSION_IDLE_S` | 600 | idle session eviction → `resync.required{reason:"evicted"}` |
