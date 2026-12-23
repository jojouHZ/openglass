#!/usr/bin/env python3
# Copyright (C) 2025 OpenGlass contributors
# SPDX-License-Identifier: AGPL-3.0-only
"""Hand-picked mutation sample for the security-critical code.

Each entry in mutation_sample.json breaks one rule the product depends on
(an authorization check, a token rule, a rate limit, a pin check, ...). The
script applies it to a copy of the file, runs the tests that should notice,
restores the file and reports KILLED (a test failed: good) or SURVIVED (no test
noticed: a gap, unless the mutant is equivalent).

    python3 scripts/mutation_sample.py            # all mutations
    python3 scripts/mutation_sample.py G7 T4      # selected ids
    OPENGLASS_TEST_PG_DSN=postgres://... python3 scripts/mutation_sample.py P1 P2

Mutations marked requires_env are skipped when the variable is unset (their
result would be a false SURVIVED). A mutation whose build fails is reported as
INVALID, never as killed. The working tree must be clean: every mutated file is
restored with `git checkout` afterwards.
"""
import json
import os
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.environ["PATH"] = os.path.expanduser("~/sdk/go/bin") + ":" + os.path.expanduser("~/go/bin") + ":" + os.environ["PATH"]


def run(m):
    path = os.path.join(ROOT, m["file"])
    src = open(path).read()
    if src.count(m["old"]) != 1:
        return "SKIPPED (pattern not found exactly once: update the sample)", ""
    if m.get("requires_env") and not os.environ.get(m["requires_env"]):
        return f"SKIPPED ({m['requires_env']} not set)", ""
    open(path, "w").write(src.replace(m["old"], m["new"]))
    try:
        p = subprocess.run(m["cmd"], shell=True, cwd=os.path.join(ROOT, m.get("cwd", ".")),
                           capture_output=True, text=True, timeout=300)
        out = p.stdout + p.stderr
        if p.returncode == 0:
            return "SURVIVED", ""
        if "build failed" in out or "[setup failed]" in out or "error TS" in out:
            return "INVALID (the mutant does not build)", ""
        by = next((l.strip() for l in out.splitlines() if l.startswith("--- FAIL") or "×" in l), "")
        return "KILLED", by[:110]
    except subprocess.TimeoutExpired:
        return "KILLED (timeout)", "timeout"
    finally:
        open(path, "w").write(src)
        subprocess.run(["git", "checkout", "--", m["file"]], cwd=ROOT, check=False)


def main():
    only = set(sys.argv[1:])
    sample = [m for m in json.load(open(os.path.join(ROOT, "scripts", "mutation_sample.json"))) if not only or m["id"] in only]
    killed = survived = 0
    for m in sample:
        t0 = time.time()
        result, by = run(m)
        killed += result.startswith("KILLED")
        survived += result == "SURVIVED"
        print(f'{m["id"]:4} {result:12} {round(time.time() - t0):3}s  {m["desc"]}  {by}', flush=True)
    print(f"\nkilled {killed}, survived {survived}, of {len(sample)}")
    sys.exit(1 if survived else 0)


if __name__ == "__main__":
    main()
