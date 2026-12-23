// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

package ci

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func repoFile(t *testing.T, rel ...string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(append([]string{"..", ".."}, rel...)...)) // #nosec G304 -- fixed repository paths
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestRelease_BinariesAreStaticAndTrimmed(t *testing.T) {
	rel := repoFile(t, ".github", "workflows", "release.yml")
	for _, want := range []string{"CGO_ENABLED=0", "-trimpath", "GOARCH=$arch", "amd64 arm64", "./cmd/${bin}"} {
		if !strings.Contains(rel, want) {
			t.Errorf("release.yml build step lost %q", want)
		}
	}
}

func TestRelease_ChecksumsAreSignedAttestedAndPublishedPerTag(t *testing.T) {
	rel := repoFile(t, ".github", "workflows", "release.yml")
	for _, want := range []string{
		"sha256sum * | tee SHA256SUMS",
		"cosign sign-blob --yes --bundle SHA256SUMS.sigstore.json SHA256SUMS",
		"attest-build-provenance",
		"--verify-tag",
		`*-*) flag="--prerelease"`,
		"pnpm verify:mvp-bundle",
		`test -s notes.md`,
	} {
		if !strings.Contains(rel, want) {
			t.Errorf("release.yml lost %q", want)
		}
	}
	if !regexp.MustCompile(`(?s)publish:.*needs: build`).MatchString(rel) {
		t.Error("publishing must depend on the build job")
	}
}

func TestImage_IsSignedAttestedAndPreReleasesNeverMoveLatest(t *testing.T) {
	img := repoFile(t, ".github", "workflows", "image.yml")
	for _, want := range []string{
		"provenance: mode=max", "sbom: true", "push-to-registry: true",
		`cosign sign --yes "${IMAGE}@${{ steps.push.outputs.digest }}"`,
		"${GITHUB_REPOSITORY_OWNER,,}", // registry references must be lowercase
		"type=raw,value=latest,enable=${{ !contains(github.ref_name, '-') }}",
	} {
		if !strings.Contains(img, want) {
			t.Errorf("image.yml lost %q", want)
		}
	}
}

func TestDockerfile_BaseImagesPinnedAndRunsUnprivileged(t *testing.T) {
	df := repoFile(t, "Dockerfile")
	from := regexp.MustCompile(`(?m)^FROM\s+(\S+)`).FindAllStringSubmatch(df, -1)
	if len(from) < 2 {
		t.Fatalf("expected a multi-stage build, found %d FROM lines", len(from))
	}
	for _, m := range from {
		if !regexp.MustCompile(`@sha256:[0-9a-f]{64}$`).MatchString(m[1]) {
			t.Errorf("base image %s is not pinned by digest", m[1])
		}
	}
	last := df[strings.LastIndex(df, "FROM "):]
	if !regexp.MustCompile(`(?m)^USER\s+\S+`).MatchString(last) || strings.Contains(last, "USER root") {
		t.Error("the runtime stage must drop root")
	}
}

// F-R4.26 / F-R5.20: the released PWA must be built for the live API.
func TestRelease_PWAIsBuiltForTheLiveAPI(t *testing.T) {
	t.Skip("F-R4.26: release.yml runs a plain `pnpm build`, so the PWA bundle falls back to the mock API; enable with the fix slice")
	rel := repoFile(t, ".github", "workflows", "release.yml")
	if !regexp.MustCompile(`VITE_API_MODE[:=]\s*live`).MatchString(rel) {
		t.Error("release.yml must build the PWA with VITE_API_MODE=live")
	}
}

// F-R6.7: binaries ship for arm64, the image only for the runner's amd64.
func TestImage_IsMultiArch(t *testing.T) {
	t.Skip("F-R6.7: image.yml builds one platform; enable with the fix slice")
	if !strings.Contains(repoFile(t, ".github", "workflows", "image.yml"), "linux/arm64") {
		t.Error("image.yml does not build linux/arm64")
	}
}

// F-R6.8: the documented verification accepts a signature from ANY workflow in
// the repository, not just the release workflows on a version tag.
func TestReleaseDocs_VerificationPinsTheWorkflowIdentity(t *testing.T) {
	t.Skip("F-R6.8: docs/dev/releasing.md uses a repository-wide identity regexp; enable with the fix slice")
	doc := repoFile(t, "docs", "dev", "releasing.md")
	if !strings.Contains(doc, `.github/workflows/`) || !strings.Contains(doc, "refs/tags/v") {
		t.Error("pin --certificate-identity-regexp to the release workflows on refs/tags/v*")
	}
}
