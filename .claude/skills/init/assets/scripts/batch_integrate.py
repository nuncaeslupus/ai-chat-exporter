#!/usr/bin/env python3
"""batch_integrate.py — merge a round's task branches into one integration branch.

Under `queue.integration = "batch"` workers push branches and open no PR. This
merges them locally, widest first (most files changed, then task id, so two runs
over the same branches agree), into a branch cut from the base. A branch that
conflicts is aborted and left out: it falls back to its own PR, opened after the
batch merges and rebased on the new default branch. Local merges honour
`.gitattributes`, so `merge=union` files (`queue.append-only`) do not conflict
here the way they would on GitHub.

The full gate then runs once on the result (`fast_gate.sh --full`), and one PR
carries every `Closes #N` the merged commits name.

Usage:
    batch_integrate.py --name <integration-branch> [--start <base>] <id>=<branch> ...

Prints one JSON object: {"branch", "base", "merged": [ids], "deferred": [ids],
"closes": ["#N", ...]}. Exit 0 when the merges ran (even if all deferred),
2 on a usage error: a dirty tree, an unknown ref, or no branches.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys

CLOSES = re.compile(r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(#\d+)", re.IGNORECASE)


def git(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=check)


def width(base: str, branch: str) -> int:
    out = git("diff", "--name-only", f"{base}...{branch}").stdout
    return len([line for line in out.splitlines() if line.strip()])


def order(base: str, branches: dict[str, str]) -> list[str]:
    """Task ids widest first: the branch touching the most files sets the shape the
    others merge onto, which is the order worker-loop.md asks for by hand."""
    return sorted(branches, key=lambda t: (-width(base, branches[t]), t))


def integrate(name: str, base: str, branches: dict[str, str]) -> dict[str, object]:
    git("checkout", "-q", "-B", name, base)
    merged: list[str] = []
    deferred: list[str] = []
    closes: list[str] = []
    for task in order(base, branches):
        branch = branches[task]
        msg = f"merge {task} ({branch}) into batch {name}"
        if git("merge", "--no-ff", "--no-edit", "-m", msg, branch, check=False).returncode:
            git("merge", "--abort", check=False)
            deferred.append(task)
            continue
        merged.append(task)
        log = git("log", "--format=%B", f"{base}..{branch}").stdout
        closes += [m for m in CLOSES.findall(log) if m not in closes]
    return {"branch": name, "base": base, "merged": merged, "deferred": deferred, "closes": closes}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--name", required=True, help="integration branch to (re)create")
    parser.add_argument(
        "--start",
        default="origin/main",
        help="ref the batch branch starts from (default: origin/main)",
    )
    parser.add_argument("branches", nargs="+", help="<task-id>=<branch>")
    args = parser.parse_args(argv)

    branches: dict[str, str] = {}
    for item in args.branches:
        task, sep, branch = item.partition("=")
        if not sep or not task or not branch:
            print(f"batch_integrate: expected <task-id>=<branch>, got {item!r}", file=sys.stderr)
            return 2
        branches[task] = branch
    if git("status", "--porcelain").stdout.strip():
        print(
            "batch_integrate: the working tree is not clean; commit or stash first", file=sys.stderr
        )
        return 2
    for ref in [args.start, *branches.values()]:
        if git("rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}", check=False).returncode:
            print(f"batch_integrate: unknown ref {ref!r}", file=sys.stderr)
            return 2

    print(json.dumps(integrate(args.name, args.start, branches)))
    return 0


if __name__ == "__main__":
    # Windows consoles default to a legacy codepage; a non-ASCII branch name or
    # message must degrade to "?", never take the process down.
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
