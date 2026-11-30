# Plan M — pre-beta fix scope

Source: the owner's three-browser manual test (17-27 Nov 2026, Alice / Bob /
Carol) plus the decisions below. The test passed T0-T11 and produced 29
defects (BUG-1..29) and three UX notes. This plan orders the fixes into
slices; the bug numbers refer to the owner test log.

## Owner decisions

- Backlog: the three-user busy-invite E2E is in scope; manual `requestedTag`
  entry in S3 is **not** (stays in the backlog).
- A busy or unverified private invite never reveals the receiver's pin state:
  the sender sees one generic text ("could not start a session").
- Device-key housekeeping: unused keys are revoked after 30 days, at most 5
  active keys per user, revoked rows are deleted after 90 days.
- Theme is kept on the device, per user (`theme:<userId>`), for the MVP.
- Pilot: about ten acquaintances for one week on a throw-away server, then the
  whole deployment is deleted. Access is a master invite (50 uses, 30 days)
  plus a fixed master code for `@demo.openglass.space` addresses. The pilot
  server must set a random `OPENGLASS_JWT_SECRET` together with
  `OPENGLASS_DEV_MODE=1` (without it the server signs tokens with a built-in
  development secret) and must be served over HTTPS. The real beta is a later
  deployment on a fresh server with real OTP delivery (R1).

## Working rules

One branch and one PR per slice; regression test first (red), then the fix,
one commit per meaningful step; `GATE_ONLY=go` for Go slices (the
Postgres-backed store-parity suite only runs locally), `GATE_ONLY=web` for
web slices, full gate at the slice boundary, CI green before merge. Merge only
on the owner's command. A security finding blocks its slice. After each slice
the matching manual steps are repeated.

## Order and slices

| Slice | Scope | Bugs |
|---|---|---|
| S0 | E2E baseline of the positive states seen in the manual test, written to pass on the current code and fail on a regression (mutation-checked) | - |
| S1 | OTP hardening | BUG-26 |
| S2 | Device-key lifecycle | BUG-9, 7, 8 |
| S3 | Private-session lifecycle | BUG-24, 10, 11, 15, 16, 22, 23 |
| S4 | Private-layer look and one-step start | BUG-12, 13, 14, 17, 18, 19, 20, 28, 29, UX-2 |
| S5 | Public layer and small defects | BUG-1, 2, 3, 4, 5, 6, 25, 27, UX-3 |

After S5: P1 (fuzz tests, badges, ROADMAP refresh), release preparation, the
server test by the owner, then the `v0.1.0-beta.1` pre-release.

### S0 — E2E baseline
Playwright on real Chromium, three seeded users: group create / accept /
rights / rename / transfer / leave; attachments; reply, edit, delete;
in-chat search; history paging and reload; three-user busy invite; the
confirmation when starting a second private session; archive text and retract
after a contact removal; user report. Two-sided device verification is added
in S2 because that screen changes.

### S1 — OTP hardening (security, blocking)
Today there is one OTP record per e-mail (a new request replaces it), a 60 s
cooldown per e-mail and one shared attempts counter, so anyone who knows an
address can overwrite the owner's code, keep the owner out and burn the
attempts. Fix: codes bound to the request (`challengeId` returned only to the
requester), up to three active codes per e-mail, attempts per code, per-IP and
per-e-mail limits, a repeated request inside the window re-sends the same
valid code. Mem and PG stores behave identically; the OpenAPI contract and the
client change together. Demo access keeps working (explicit test: the fixed
code signs in a demo address, a real address never accepts it). No existence
oracle (identical responses), constant-time comparison.

#### S1 review follow-ups (owner decisions)

- **Older codes stay valid.** A new request does not replace the owner's
  earlier code; codes live until they expire, are used, or the address signs
  in. (The plan first said "resend the same valid code", which is impossible
  because only a hash is stored.) The owner approved this: it is a common
  pattern in exchanges and wallets.
- **S1-F1, trusted proxies (done in S1).** The client address is the TCP peer
  unless the peer is listed in `OPENGLASS_TRUSTED_PROXIES`; only then is the
  rightmost untrusted `X-Forwarded-For` hop used. The production compose file
  trusts the Docker network of the reverse proxy.
- **S1-R1, residual risk (open design item).** A botnet of distinct clients
  can fill the five slots of an address for ten minutes and so block the
  owner's *new* requests (a code already sent stays valid). To be designed
  before the pilot server, options to weigh: a small proof-of-work or similar
  cost before a code is mailed; a larger cap with a per-client share so no
  single requester can hold many slots; sending the owner a login link that
  works regardless of the slots; a stricter limit on unknown-IP bursts per
  address. The decision is recorded here once made.
- **Not yet verified:** the real OTP sign-in through a browser. Re-checked
  locally after all bug-fix slices (the E2E specs sign in with seeded tokens).

### S2 — Device-key lifecycle
Keys are never revoked: revoking or ending a session leaves its key active
(5 active keys for one user after 4 sessions were revoked). Fix: a
`session_id` on `device_identity_keys`, revoke the key together with its
session in one transaction, housekeeping (last-seen, 30-day auto-revoke, cap
of 5, delete revoked rows after 90 days); the client compares a pin with the
directory (changed or revoked key shows "re-verify" instead of a green shield);
the verification screen drops the device dropdown; `?verify=1` is stripped
after first use (BUG-8).

### S3 — Private-session lifecycle
Contact removal (own or incoming) burns the live private session on both
sides, disables the private composer, clears the chip and the pins (BUG-24).
A session never ends silently: every close has a reason and a plain-language
text; an invite from an unverified peer is no longer dropped silently, both
sides get the generic text (BUG-10, 11). View-once semantics are checked in
code first, then fixed so the receiver's copy is purged on read (BUG-15).
Ending a session with the switch asks first, exactly like Burn, in one compact
centred modal that blocks the screen (BUG-16, 22). Returning to a chat with a
live session restores the private view (BUG-23).

### S4 — Private-layer look
One action starts private mode (the switch sends the invite, with a visible
cancel); the private look applies only with a live session or invite; the
user-facing background switch is removed. Lock means "not verified / blocked"
(tap opens the verification or an explanation), the Venetian mask means
verified, and replaces the lock in the switch, the bubbles and the background
pattern. Private bubbles clearly differ from public ones; the background is
split along the divider; no "Verify device" button in the private view; the
view-once flame is red and its toggle actually toggles, contrasts and is
centred; the composer grows automatically from one line, with a small radius
and no manual resize; the chat-list mask sits next to the unread counter.
Checks: MVP bundle guard (no private artifacts in the release bundle), the
four-palette contrast test, component tests.

### S5 — Public layer and small defects
Dead "send again" button hidden or working within the limit; unread counter
on the Chats tab; typing indicator in public chats; pinned-message bar;
selection circle in New group and the add-member picker; readable permission
names; long words wrap at 360 px; per-user theme key; BUG-25 investigated.

## Post-MVP (decided during the test)

- Contact-request abuse model (after the iOS/Android shell): a decline is
  shown to the sender, at most three requests per contact per 24 hours, a
  block offer after two declines, a blocked sender sees no request button.
- Mobile notification for a private invite that arrives while the user is in
  another chat (with the shell).
- Extraction of the code-graph and docs-vectorization tooling into a
  standalone installable project, never part of the server deployment.
