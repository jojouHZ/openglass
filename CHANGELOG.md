# Changelog

All notable changes to OpenGlass are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html): `0.x` releases may
change behaviour between minor versions, and a hyphenated suffix
(`-beta.N`) marks a pre-release.

## [Unreleased]

## [0.1.0-beta.0] - trial pre-release

A trial cut of the same code as 0.1.0-beta.1, published only to verify the
release pipeline end to end (build, checksums, Sigstore signature, build
provenance, GHCR image). It is not meant to be installed; use 0.1.0-beta.1.

## [0.1.0-beta.1] - 2026-12-09 (pre-release)

First public beta of a self-hosted secure messenger with two privacy layers,
for closed communities and private deployments. **This is a pre-release for a
small pilot, not for production use**: sign-in e-mail delivery is not wired
(a demo mode with fixed codes exists for test servers) and there is no
production deployment guide yet.

### Public layer

- Invite-only registration with an e-mail one-time code; contacts by tag with a
  request-and-accept (consent) model; direct, group and saved-messages chats
  with owner and member rights.
- Messages: send, edit (15 minutes), retract with a tombstone, replies, pins,
  read receipts, typing indicators, presence for mutual contacts, in-chat
  search, history paging.
- Attachments (25 MiB) with member-only access; user reports with an operator
  CLI (`ogadmin invites`, `ogadmin reports`).
- Archived direct chats after a contact removal keep their history, allow
  retracting, and disable sending, editing and pinning.

### Private layer (development tier only, not in the release PWA bundle)

- Ephemeral end-to-end encrypted one-to-one sessions through a blind relay:
  ECDH and AES-GCM, signed handshake, device identity keys, a public key
  directory, local device pins and a two-sided verification ritual (six
  objects and six digits).
- One-action start, a lock and a Venetian-mask switch, tap-to-open view-once
  messages, zero-trace teardown, sessions that end with a clear reason and
  die with the contact, a busy-invite rule and a confirmation before replacing
  a live session.

### Security

- Sign-in codes are bound to a per-request challenge, with per-client limits,
  so a stranger who knows an address cannot lock its owner out.
- Device keys live exactly as long as their session; a pin shows "key changed"
  when the pinned key is revoked or replaced.
- `X-Forwarded-For` is trusted only from configured proxies.
- Expired access tokens refresh once and retry instead of failing a screen.
- Native Go fuzz tests for relay frames and request validators, CodeQL, Trivy,
  govulncheck, SHA-pinned actions, and Dependabot with a seven-day cooldown.

### Release artifacts

- Linux server and `ogadmin` binaries, the release PWA bundle and
  `SHA256SUMS`, with a keyless Sigstore signature and build-provenance
  attestations; a container image on GHCR.

### Known limits

- No sign-in e-mail delivery, no production deployment guide, no mobile or
  desktop shells yet; the private layer is not part of the release PWA.
- Contact-request abuse limits, sign-in by link and mobile notifications are
  planned after the beta (see `docs/ROADMAP.md`).

The release pipeline was exercised by the trial pre-release 0.1.0-beta.0
(checksums, Sigstore signature, build provenance and the GHCR image were
verified with `cosign` and `gh attestation`).

[Unreleased]: https://github.com/jojouHZ/openglass/compare/v0.1.0-beta.1...HEAD
[0.1.0-beta.1]: https://github.com/jojouHZ/openglass/releases/tag/v0.1.0-beta.1
[0.1.0-beta.0]: https://github.com/jojouHZ/openglass/releases/tag/v0.1.0-beta.0
