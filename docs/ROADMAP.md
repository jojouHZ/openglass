# OpenGlass Roadmap

North star: **a laconic product with no stubs** — every UI element either
works or honestly doesn't exist. Placeholders, dead tabs and 501 routes
are defects, not savings.

## Current State (December 2026)

Two layers are implemented and CI-verified: public messaging (PG-backed,
realtime, groups, attachments, reports, operator CLI `ogadmin`) and a
dev-tier private layer (ECDH to AES-GCM, signed handshake, device pins,
tap-to-open view-once, zero-trace teardown). The owner's three-browser manual
test (17-27 Nov) found 30 defects; plan M
([`docs/plans/M-fix-scope.md`](plans/M-fix-scope.md)) fixed them in slices
S0-S5 (E2E baseline, OTP hardening, device-key lifecycle, private-session
lifecycle, private look, public layer) and the fixes are merged or in review.

**Before the first beta** (`v0.1.0-beta.1`, a pre-release): fuzz tests and
README badges (P1), release preparation (curated notes, CHANGELOG, signed
artifacts with provenance, GHCR image), the pilot server (about ten testers
for a week, demo addresses with a fixed master code, then the whole
deployment is deleted), and a final local verification after all fixes: a
real-browser OTP sign-in, a repeat of the fixed manual steps, and the
landscape/keyboard checks on a real device. Real e-mail delivery and a
production deployment are deliberately after the beta: no provider or server
exists yet.

## Decisions since the concept review (owner-approved)

- UI target = `docs/ux/concept-07/` (Slate Tabs): tab-bar navigation, dark
  theme, same-window private session, four palettes.
- Verification is **device-bound and persistent in the dev PWA** (slice F7):
  device identity key, signed handshake, local pins, public key directory; a
  device key lives as long as its session; the release PWA has no private
  layer and no verification.
- **Lock = not available yet (device unverified), Venetian mask = verified /
  private layer.** One tap on the mask opens the start sheet whose button
  sends the invite; the private look (palette, fixed mask pattern, dashed
  private bubbles, public part dimmed above the divider) exists only while an
  invite is out or a session is live. There is no background setting; strict
  mode stays.
- A private session never ends silently and never outlives the contact; the
  other side learns only that no session could start, never why.
- Dark theme is not reserved for the private layer (hue + glyph distinguish
  it); the colour mode is kept per user on the device.
- Contacts are consent-based (request, accept); an archived direct chat keeps
  its history, allows retracting, and disables sending, editing and pinning.
- Pilot access is a master invite plus a fixed demo code for
  `@demo.openglass.space` addresses; it needs a random JWT secret, HTTPS and a
  trusted-proxy setting.

## Post-MVP Backlog

- **Private layer → production tier**: hardware keystore
  (Keychain/Keystore/safeStorage) with OS-enforced unlock limits and
  biometrics, hoster-signed identity keys, multi-tab support, HKDF domain
  separation (device identity, pinning, QR/emoji verification and the
  device lock are **built earlier**: F7 identity/pins, F8 vault + lock, F9 device trust)
- **Shells**: Capacitor, Electron, then native iOS/Android/Desktop
- **Group private chats** (currently 1-to-1 only)
- **Double Ratchet** for private sessions
- **Screenshot detection + notify**
- **Scale**: Redis-backed distributed rate limit, multi-instance relay
- **Push notifications** (if not pulled into MVP via stub removal)
- **Offline send queue**, server-side message search (public only —
  E2EE history search is impossible by design)
- **Real chat folders**
- **Auth hardening** (F8/F9 remainder): wipe-after-failures in release
  builds, hardware-backed unlock, passkey device binding, risk-based
  step-up, token binding + rotation-reuse detection, instance lock policy
- **Selected users may invite new people to the server** (not everyone;
  the operator decides who) — today only the operator issues invite codes
  (`ogadmin invites create`, always expiring in ≤ 30 days)
- **Remove a chat from my list** (per-user hide/clear of a frozen chat —
  the other side keeps their copy)
- **Contact-request message**: a short note sent together with a contact
  request (so the recipient knows who is asking and why)
- **Profile privacy setting — who may write to me**: everyone / contacts
  only / contacts and their contacts (built with the desktop client; the
  default stays "contacts only", i.e. today's consent model)
- **Cap on active outgoing contact requests** (requests themselves never
  expire — owner decision); complements the per-user rate limit
- **Rename notification to mutual contacts**
- **Desktop split view** (list | chat | info panel) — slice F6
- **Admin surface**: reports review, moderation, rare direct-DB
  overrides
- **Contact-request abuse model** (after the iOS/Android shell; replaces the
  silent decline of F1): a declined request is shown to the sender as
  "declined"; one user may send at most 3 requests to the same contact within
  24 hours; after two declines the recipient is offered to block the sender;
  a blocked sender can no longer send requests and sees no request button at
  all (the silent mechanic is the block, not the decline)
- **Sign-in by link** (or link plus code) designed together with real e-mail
  delivery and the shells: a 128-bit token removes the pending-code slot cap
  that a six-digit code needs (OTP residual risk S1-R1)
- **Real e-mail delivery (SMTP)** and a production deployment on a fresh server
- **Mobile notification for a private invite** that arrives while the user is
  in another chat (with the shell)
- **iOS shell**: a thin WKWebView/Capacitor shell that opens the PWA from the
  deployed server over HTTPS and maps the app lifecycle to the private
  module's connect/stop/teardown; app lock with biometrics, passcode or an
  authenticator; checks for service workers, IndexedDB persistence and the
  keyboard on a real device come first
- **Code-graph and docs-vectorization tooling** as a standalone installable
  project or plugin (console install), never part of the server deployment;
  until then it lives in its own Go module outside the server `go.mod`
- **Incremental knowledge-base sync** (content hash plus positional IDs,
  reuse of moved chunks, model and chunker version in the cache identity) and
  CI snapshot publishing so a local checkout can pull a fresh vector index
- **Course production** (docs/course)

## UX/UI Direction

- **Target: concept 07 "Slate Tabs"** (`docs/ux/concept-07/`), built on
  shadcn-vue + Reka UI (owned code, no runtime library); tokens v3 in
  `docs/ux/design-tokens.md`. Telegram's row density and GetStream's
  component discipline remain structural references only.
- Private layer inside the host chat window keeps one mental model: a
  conversation that can go private, not a separate app mode.

## Slicing Order — status

The feature slices F1-F9 shipped or were replaced by plan M. Plan M is the
pre-beta fix scope; its slices are small, one PR each, with the regression
test first:

| Slice | Scope | State |
|-------|-------|-------|
| S0 | E2E baseline of the manual-test positive states | merged |
| S1 | OTP hardening (challenge-bound codes, trusted proxies) | merged |
| S2 | Device-key lifecycle (key follows session, pin vs directory) | merged |
| S3 | Private-session lifecycle (end reasons, view-once, restore, confirm) | merged |
| S4 | Private look and one-action start | merged |
| S5 | Public layer and small defects | in review |
| P1 | Fuzz tests, README badges, this roadmap | in progress |

Release-MVP boundary for auth/lock (owner-confirmed): optional app lock
(PIN + passkey where supported), email+OTP on every new device,
sessions list, new-device login email. After MVP — and implemented fully
on **desktop first**: wipe-after-failures in release builds, hardware
unlock, passkey device binding, risk-based step-up, instance lock policy.

Rationale: F1 is a security fix (group spam) and a hard dependency of the
Contacts tab; F2 would be built twice if done on the old styling, so it
lives inside F5; F7 precedes the private pane because the header lock,
composer lock and chat-list chip read its state.
