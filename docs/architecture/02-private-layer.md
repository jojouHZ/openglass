# Private Layer — Ephemeral Live Sessions

> **Status: IMPLEMENTED — dev tier.** The relay endpoint, key exchange, SAS
> verification, view-once burn and zero-trace teardown all ship inside the
> internal `pwa-dev` demo build (`VITE_PRIVATE_MODULE=1` + live API) and are
> covered by real-browser E2E. The production PWA bundle still excludes the
> module. Dev-tier caveats: session keys are ephemeral in-memory CryptoKeys
> (no hardware keystore yet), single-tab per browser, and the guarantee
> applies only after SAS verification.

The private layer provides **burnable end-to-end encrypted chats**: live
sessions that exist only while both parties are present, where the server acts
as a blind relay and stores nothing.

Primary use case: passing confidential data (credentials, tokens, secrets)
inside an otherwise normal conversation — agree in public, transmit in private.

## Core Properties

- **1-to-1 only.** Group private chats are out of scope.
- **Zero persistence.** The server relays encrypted blobs and keeps nothing.
- **Live sessions.** A session exists while both participants are connected.
- **Cheap cryptography + local-first** — per-chat session keys, RAM-only state,
  keys die with the chat.

## Session Lifecycle

### Invite flow (via the public layer)

1. Both users are mutual contacts.
2. User A taps **[Invite to private chat]** inside their public chat.
3. User B sees an invite message → **accept** or **decline**.
4. On accept: a separate private chat window opens;
   ECDH key exchange happens over the relay channel.
5. On decline: nothing is created.

The public chat is the **control channel**; content never flows through it.

### Lifetime configuration (set at creation)

- Range: **1 minute – 24 hours**, default **10 minutes**.
- Free-form custom duration input (no fixed preset list).
- The last chosen value is remembered for next time.

### Per-message burn (optional, set at creation)

Each message can additionally burn after being read — independent of the
session lifetime.

### Death triggers

| Trigger | Behaviour |
|---------|-----------|
| Timer expires | Session ends, keys destroyed, window closes |
| Either party disconnects | Grace window ~60 s (reconnect resumes the session; keys held in RAM). Strict mode at creation: die instantly. |
| Manual burn | Either participant can kill the session |
| App suspended (iOS) | OS kills the socket → grace window counts down → death if not resumed |

## Cryptography

- **Session keys**: generated client-side **per chat**, ECDH exchange over the
  relay; live in RAM only; destroyed with the chat.
- **Identity keys**: long-term, stored in platform secure storage —
  iOS/macOS Keychain (Secure Enclave), Android Keystore, Electron `safeStorage`.
- **Dev-tier exception (pwa-dev only)**: the internal demo host has no
  keystore, so identity keys are **non-extractable `CryptoKey` objects in a
  dedicated IndexedDB** (`openglass-private`) holding the **device identity
  and the pinned peer keys** — never messages or session keys. The store is
  scoped per signed-in user and is **wiped on sign-out / device revoke /
  vault wipe** (see `docs/plans/F7-device-identity.md` and `docs/plans/F8-device-vault-lock.md`). Weakest
  tier of all shells — no enclave, XSS-compromisable (a script can *use*
  the key to sign but cannot export it) — and it exists **only** in the
  `pwa-dev` build; `pwa-mvp` ships no private code at all. Zero-trace
  rules: `docs/api/relay-events.md`.
- **Message encryption**: blobs encrypted client-side before they reach the
  relay; the server sees ciphertext only.
- **No Double Ratchet for v1**: a single ECDH session key is sufficient for
  sessions measured in minutes. Ratcheting is a post-MVP upgrade.

## MITM Protection — Fingerprint Verification

**This is the load-bearing piece, and it deserves bluntness.** A relay —
malicious or compromised — can MITM the ECDH exchange: it substitutes both
public keys, terminates the encryption on itself, and re-encrypts onward.
The "blind relay" guarantee does not exist unless the clients authenticate
the key exchange.

> **Status:** the target model below is owner-approved and lands with
> slice F7 (`docs/plans/F7-device-identity.md`). Until then the dev tier
> compares a per-session SAS fingerprint (derived from both *session*
> public keys) and labels unverified sessions as such.

Mitigation, in two tiers:

1. **Out-of-band verification ritual (before any session).** Each device
   has a long-term **identity key** (ECDSA P-256, non-extractable in the
   dev tier). Two devices compare a short fingerprint derived from *both
   identity public keys* — 5 emoji (compare out loud or in person) or a
   QR when meeting — and each side **pins** the other's identity key
   locally (device pair, TOFU; US-5.3a). The ritual never takes place
   inside a session and the server never learns that it happened.
2. **Signed handshake.** Every session's ephemeral ECDH public key is
   signed by the sender's identity key; the receiver verifies the
   signature against the *pinned* key. A relay that substitutes ephemeral
   keys cannot forge the signature, so for pinned pairs the MITM is
   mathematically closed — no per-session emoji comparison is needed.

Consequences, honestly:

- **Pinned pair** → relay is blind. Ciphertext and metadata only.
- **Unpinned pair** → no private session can be sent or accepted: the UI
  shows a lock instead of the layer switch until the ritual is done. The
  old "unverified but encrypted" session state no longer exists.
- **Key change** (a pinned user presents an unknown identity key) → shown
  as an unknown new device; private sessions with it are blocked until it
  is verified. A pinned key that *itself* changes for a known device is
  treated the same (prominent banner, re-verification required).
- **Look and start**: the header switch is a lock while the contact's device
  is unverified (a tap explains, then opens the verification) and a Venetian
  mask once it is. One tap on the mask opens the start sheet; its button
  sends the invite. The private look (palette, mask pattern, dashed private
  bubbles, public part dimmed above the divider) exists only while an invite
  is out or a session is live, and the pattern is not a user setting. A
  waiting invite has a visible Cancel that also leaves the private look.
- **Session lifecycle**: a private session never ends silently. Contact
  removal (by either side) burns any live or pending session with that peer
  and forgets its device pin, on both devices. A failed handshake, or an
  invite from a peer this device has not verified, ends with a plain
  reason and the next step shown to the local user (verify the device, or
  "no longer a contact"); the other side only ever learns that no session
  could start, never *why* (no oracle on the pin state). A live session is
  restored when the chat is opened again, and turning the layer off with a
  live session asks first, exactly like "Burn session".
- **View-once**: the receiver gets a closed placeholder. Nothing is
  receipted, and no text crosses the host boundary, until the reader taps
  to open it; the receipt then removes the sender's copy, and closing or
  leaving the screen removes the reader's.
- **Key lifecycle**: a published key is bound to the session that published
  it and ends with it (sign-out, session revoke); at most five stay active per
  user, keys idle for 30 days are revoked and revoked rows are deleted after
  90 days. Hosts show a pin as verified only while the pinned key is still in
  the contact's directory; a revoked or replaced key shows "key changed" with
  no ritual opened. An unreachable directory never raises a false alarm.
- The public-key **directory** (backend) is untrusted storage: it only
  helps devices find each other's public keys. A malicious server can lie
  to it — exactly what the ritual catches.
- Loss of a device or its local data = loss of its identity and pins =
  re-verify (no key backup, by design).

## Relay Semantics

- The Go relay routes opaque encrypted envelopes between the two connected
  clients.
- Envelopes are buffered **in-process (RAM only)** during the grace window —
  see `04-backend.md`. No Redis, no disk, no logs of content.
- Session resumption after a network blip requires a **resume token** issued
  at accept time — prevents buffer hijack during the grace window.
- Key/queue names use opaque session UUIDs — no user pairing in identifiers.

## Platform Availability & Implementation Plan

Private layer is **native-shells only** in production — the internal
`pwa-dev` demo host is the sole exception (dev-tier, IndexedDB keys).

Implementation order — the path to the post-MVP goal *"a running server
serves private-layer clients on any device"* (milestone **v0.9.0**,
pre-1.0 GA):

| Order | Shell | Identity key storage | Why this order |
|-------|-------|----------------------|----------------|
| 1 | **pwa-dev** (internal) | IndexedDB, non-extractable | testable today, unblocks the whole stack's E2E before any shell exists |
| 2 | **Desktop (Electron)** | `safeStorage` | first *real* client — buildable and testable immediately, no store/signing pipeline needed |
| 3 | **Android (Capacitor)** | Keystore | second-largest target, mature keystore API |
| 4 | **iOS (Capacitor)** | Keychain / Secure Enclave | strongest storage, most pipeline overhead (signing, entitlements, App Store) — last |
| — | **macOS** | Keychain (via Electron `safeStorage` or native) | covered by the desktop shell unless a native client appears |

Same rule everywhere: private code is a remote module loaded only by
shells entitled to it; a shell that shouldn't have private simply never
receives the module (build exclusion on pwa, platform entitlement on
native).

## Optional / Post-MVP

## Optional / Post-MVP

- Screenshot notification ("X took a screenshot") — iOS can detect, not
  prevent; deterrent feature, added after core polish.
- Double Ratchet per-message forward secrecy.
- Multi-device private sessions.
