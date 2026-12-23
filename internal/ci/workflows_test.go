// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Package ci holds repository guards over the CI/CD definitions. It has no
// production code: the tests read .github/workflows and fail when a workflow
// drifts from the supply-chain rules the project committed to.
package ci

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

type workflow struct {
	name string
	text string
	jobs map[string]string // job id -> its YAML block
}

var (
	jobKeyRe = regexp.MustCompile(`(?m)^  ([A-Za-z0-9_-]+):\s*$`)
	usesRe   = regexp.MustCompile(`(?m)^\s*(?:-\s*)?uses:\s*(\S+)`)
	shaRe    = regexp.MustCompile(`@[0-9a-f]{40}$`)
)

func workflows(t *testing.T) []workflow {
	t.Helper()
	files, err := filepath.Glob(filepath.Join("..", "..", ".github", "workflows", "*.yml"))
	if err != nil || len(files) < 6 {
		t.Fatalf("found %d workflows (%v); the guard needs the repository layout", len(files), err)
	}
	var out []workflow
	for _, f := range files {
		b, err := os.ReadFile(f) // #nosec G304 -- fixed repository path
		if err != nil {
			t.Fatal(err)
		}
		w := workflow{name: filepath.Base(f), text: string(b), jobs: map[string]string{}}
		i := strings.Index(w.text, "\njobs:")
		if i < 0 {
			t.Fatalf("%s has no jobs block", w.name)
		}
		body := w.text[i+len("\njobs:"):]
		idx := jobKeyRe.FindAllStringSubmatchIndex(body, -1)
		for n, m := range idx {
			end := len(body)
			if n+1 < len(idx) {
				end = idx[n+1][0]
			}
			w.jobs[body[m[2]:m[3]]] = body[m[0]:end]
		}
		out = append(out, w)
	}
	return out
}

func TestWorkflows_ActionsArePinnedToCommits(t *testing.T) {
	for _, w := range workflows(t) {
		for _, m := range usesRe.FindAllStringSubmatch(w.text, -1) {
			if strings.HasPrefix(m[1], "./") {
				continue
			}
			if !shaRe.MatchString(m[1]) {
				t.Errorf("%s uses %s: pin third-party actions to a full commit SHA", w.name, m[1])
			}
		}
	}
}

func TestWorkflows_TokenIsReadOnlyUnlessAJobNeedsMore(t *testing.T) {
	// the only jobs allowed to write, and what for
	allowed := map[string][]string{
		"release.yml":   {"contents: write", "id-token: write", "attestations: write"},
		"image.yml":     {"contents: read", "packages: write", "id-token: write", "attestations: write"},
		"codeql.yml":    {"security-events: write"},
		"scorecard.yml": {"security-events: write", "id-token: write"},
	}
	writeRe := regexp.MustCompile(`(?m)^\s+([a-z-]+): write\s*(?:#.*)?$`)
	for _, w := range workflows(t) {
		head := w.text[:strings.Index(w.text, "\njobs:")]
		if !regexp.MustCompile(`(?m)^permissions:`).MatchString(head) {
			t.Errorf("%s has no top-level permissions: block (default token would be broad)", w.name)
		}
		if strings.Contains(w.text, "write-all") {
			t.Errorf("%s grants write-all", w.name)
		}
		for _, m := range writeRe.FindAllStringSubmatch(w.text, -1) {
			grant := m[1] + ": write"
			ok := false
			for _, a := range allowed[w.name] {
				if a == grant {
					ok = true
				}
			}
			if !ok {
				t.Errorf("%s grants %q which is not on the audited list", w.name, grant)
			}
		}
	}
}

func TestWorkflows_NoUntrustedTriggersOrSecrets(t *testing.T) {
	for _, w := range workflows(t) {
		if strings.Contains(w.text, "pull_request_target") {
			t.Errorf("%s uses pull_request_target (runs fork code with repository trust)", w.name)
		}
		for _, bad := range []string{"secrets.", "github.event.pull_request.title", "github.event.pull_request.body", "github.head_ref"} {
			if strings.Contains(w.text, bad) {
				t.Errorf("%s references %q", w.name, bad)
			}
		}
	}
}

func TestWorkflows_EveryJobHasATimeout(t *testing.T) {
	for _, w := range workflows(t) {
		for id, block := range w.jobs {
			if !strings.Contains(block, "timeout-minutes:") {
				t.Errorf("%s job %q has no timeout-minutes (a hung job burns runner time for 6 hours)", w.name, id)
			}
		}
	}
}

// F-R6.2: a v* tag on any commit builds, signs and publishes a release; the
// workflow never checks that the tagged commit is on main with green CI.
func TestRelease_RequiresTheTagToBeOnMain(t *testing.T) {
	t.Skip("F-R6.2: release.yml does not verify the tagged commit is on main; enable with the fix slice")
	for _, w := range workflows(t) {
		if w.name != "release.yml" && w.name != "image.yml" {
			continue
		}
		if !strings.Contains(w.text, "merge-base --is-ancestor") {
			t.Errorf("%s does not verify the tag is an ancestor of origin/main", w.name)
		}
	}
}

// F-R6.1: the secret scan is advisory, so a committed secret never fails CI.
func TestCI_SecretScanGatesTheBuild(t *testing.T) {
	t.Skip("F-R6.1: Trivy (filesystem and secrets) runs with continue-on-error; enable with the fix slice")
	for _, w := range workflows(t) {
		if w.name != "ci.yml" {
			continue
		}
		i := strings.Index(w.text, "trivy-action")
		if i < 0 {
			t.Fatal("no Trivy step")
		}
		step := w.text[i : i+400]
		if strings.Contains(step, "continue-on-error: true") {
			t.Error("the secret scan must be able to fail the build")
		}
	}
}
