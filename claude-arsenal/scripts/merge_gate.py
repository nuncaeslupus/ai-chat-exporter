#!/usr/bin/env python3
"""merge_gate.py — post merge_ready.sh's verdict as a commit status (#773).

Run by `.github/workflows/arsenal-merge-gate.yml` from the default branch. It
finds the pull request the event is about, runs `bin/merge_ready.sh` on it, and
posts the result as the status `arsenal/merge-ready` on the PR's head SHA, so
branch protection can require the verdict instead of trusting the session that
wants to merge. merge_ready.sh leaves this status out of its own inputs, or the
verdict would wait on itself.

Environment (set by the workflow): GH_TOKEN, REPO (owner/name), RUN_PR, and
HEAD_OWNER + HEAD_BRANCH (a fork PR's run carries no PR number, so it is
looked up by head branch).

Exit 0 whatever the verdict: the status carries it, and a red job would only be
a second, noisier copy of the same answer.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

CONTEXT = "arsenal/merge-ready"
HERE = Path(__file__).resolve().parent
MERGE_READY = HERE.parent / "bin" / "merge_ready.sh"

# merge_ready.sh exit code → (status state, description when it prints none).
_STATES = {
    0: ("success", "ready to merge"),
    1: ("pending", "not ready yet"),
    3: ("success", "merge-policy is never: a human merges"),
}


def _gh(*args: str) -> str:
    out = subprocess.run(["gh", "api", *args], capture_output=True, text=True, check=True)
    return out.stdout


def _pr_number(env: dict[str, str]) -> str | None:
    """The PR this event is about, or None when it is not about one."""
    for key in ("PR", "RUN_PR"):
        if env.get(key, "").isdigit():
            return env[key]
    owner, branch, repo = env.get("HEAD_OWNER"), env.get("HEAD_BRANCH"), env.get("REPO")
    if not (owner and branch and repo):
        return None
    pulls = json.loads(_gh(f"repos/{repo}/pulls?state=open&head={owner}:{branch}"))
    return str(pulls[0]["number"]) if pulls else None


def _summary(output: str) -> str:
    """The verdict's last non-empty line, cut to GitHub's 140-character limit."""
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    return (lines[-1] if lines else "")[:140]


def verdict(rc: int, output: str) -> tuple[str, str]:
    """Map merge_ready.sh's exit code and output to (state, description)."""
    state, fallback = _STATES.get(rc, ("error", f"merge_ready.sh failed (exit {rc})"))
    return state, (_summary(output) if rc in (0, 1) else "") or fallback


def main() -> int:
    env = dict(os.environ)
    repo = env.get("REPO", "")
    pr = _pr_number(env)
    if not pr or not repo:
        print("merge_gate: no open pull request for this event; nothing to post")
        return 0
    head = json.loads(_gh(f"repos/{repo}/pulls/{pr}"))["head"]["sha"]
    run = subprocess.run(
        ["bash", str(MERGE_READY), pr], capture_output=True, text=True, check=False
    )
    print(run.stdout + run.stderr)
    state, description = verdict(run.returncode, run.stdout)
    try:
        _gh(
            "-X",
            "POST",
            f"repos/{repo}/statuses/{head}",
            "-f",
            f"state={state}",
            "-f",
            f"context={CONTEXT}",
            "-f",
            f"description={description}",
        )
    except subprocess.CalledProcessError as exc:
        print(f"merge_gate: could not post the status: {exc.stderr.strip()}")
        return 0
    print(f"merge_gate: PR #{pr} {head[:12]} → {state}: {description}")
    return 0


if __name__ == "__main__":
    # A non-ASCII line must degrade to "?", never take the process down.
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
