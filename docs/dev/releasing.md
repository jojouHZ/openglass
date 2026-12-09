# Releasing

OpenGlass uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
`0.x` versions may change behaviour between minors; a hyphenated tag such as
`v0.1.0-beta.1` is a pre-release. Every released version has a unique tag
`vMAJOR.MINOR.PATCH[-pre]` and a matching section in `CHANGELOG.md`.

## Cutting a release

1. Make sure `main` is green and holds everything that belongs in the release.
2. In `CHANGELOG.md` rename the top section to the version with its date
   (keep an empty `[Unreleased]` above it) and update the compare links.
3. Merge that change, then tag `main` and push the tag:
   `git tag -a v0.1.0-beta.1 -m "OpenGlass v0.1.0-beta.1" && git push origin v0.1.0-beta.1`.
4. Two workflows start on the tag:
   - **Release** builds the Linux `server` and `ogadmin` binaries
     (amd64, arm64) and the release PWA bundle (the private layer is excluded
     and checked by the bundle guard), writes `SHA256SUMS`, signs it keyless
     with Sigstore (`SHA256SUMS.sigstore.json`), attaches build-provenance
     attestations and publishes the release with the CHANGELOG section as its
     notes (a pre-release when the tag has a hyphen).
   - **Image** pushes `ghcr.io/<owner>/openglass` with version tags (`latest`
     and `MAJOR.MINOR` only for non-pre-releases), an SBOM, max-mode
     provenance, a build-provenance attestation and a keyless signature.

## Verifying a release

- Checksums: `sha256sum -c SHA256SUMS`.
- Signature: `cosign verify-blob --bundle SHA256SUMS.sigstore.json
  --certificate-identity-regexp 'https://github.com/<owner>/openglass/' 
  --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS`.
- Provenance: `gh attestation verify <file> --repo <owner>/openglass`.
- Image: `cosign verify ghcr.io/<owner>/openglass:<tag>` with the same identity
  and issuer.

## Notes

- All actions in these workflows are pinned by commit SHA; update pins through
  Dependabot, never by floating a tag.
- The workflows only run on a pushed tag. A tag that has no matching CHANGELOG
  section fails the publish job on purpose.
