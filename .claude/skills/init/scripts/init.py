#!/usr/bin/env python3
"""init.py - Bootstrap or update claude-arsenal/ in a host repository."""

import argparse
import contextlib
import datetime
import functools
import hashlib
import importlib.util
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time

try:
    import tomllib
except ModuleNotFoundError:  # Python < 3.11: say so instead of a bare traceback
    sys.exit(
        f"{sys.argv[0]}: needs Python >= 3.11, found {sys.version.split()[0]}; use a newer python3"
    )
from collections.abc import Callable
from pathlib import Path
from typing import Any

CLAUDE_MD_MARKER = "<!-- claude-arsenal: auto-managed -->"
CLAUDE_MD_END_MARKER = "<!-- /claude-arsenal: auto-managed -->"
# How the block ended before it had a closing marker.
LEGACY_BLOCK_TAIL = "@claude-arsenal/AGENTS.md"

# `{home}` is substituted with the resolved host tree — the block is
# auto-managed and rewritten on every init, so a hand-corrected path would be
# overwritten anyway; it has to be generated right instead.
_CLAUDE_MD_TEMPLATE = """\
<!-- claude-arsenal: auto-managed -->
## Automatic session protocol

**Spawned by another session with a task assigned?** Skip to it: implement, run the
gate, and let `claude-arsenal/bin/open_task_pr.sh` push. If it prints `branch:<name>`,
return that line and stop. Never claim or release.

Otherwise, every session, without waiting to be asked, run the session-start protocol
below (`session_start.sh`, then `task_select.py`). Handover: `{home}/session/handover.md`.
Specs and plans: `status/specification.md`, `status/plan.md` (a workspace's at
`{home}/project/<ws>/`), also for another plugin's brainstorming or planning skill.

@claude-arsenal/AGENTS.md
<!-- /claude-arsenal: auto-managed -->"""

_CONFIG_TEMPLATE = """\
# claude-arsenal host configuration — yours; upstream never rewrites this file.

# The newest bundle version whose new settings you have looked at. When an
# upgrade adds a key, every session start prints one `NEW SETTING` line for it
# (its default and what it does) until you set that key here or raise this
# value to its version. /init seeds it with the version that created the file.
config-acknowledged = "@BUNDLE_VERSION@"

# How far must a task PR get before an agent may merge it?
#
#   always               The gates open_task_pr.sh already ran are the whole bar.
#   after-ci             Every required check has REPORTED, and is green.
#                        Absent is not green: no runners, no workflows, or a
#                        job that died unassigned means "wait", not "pass".
#   after-review         A review has landed (human or bot — whatever GitHub
#                        reports on the PR) and every comment it raised is
#                        fixed or answered. CI is NOT consulted. This is the
#                        value for a repo with no CI, or whose CI is
#                        unavailable rather than failing.
#   after-ci-and-review  Both of the two above: green checks AND a review whose
#                        comments are all addressed. The usual choice for a repo
#                        that has CI and a review bot — pick this one if you
#                        expect "wait for green, answer the bot, then merge".
#
# For both review policies, when no bot or human review is available on the
# head — the bot is rate-limited, over a free-tier cap, skipped the repo, or
# silent past bot-wait-min — a CLEARING ADVERSARIAL REVIEW recorded for the
# head SHA is the review: `claude-arsenal/bin/adversarial_review.sh marker
# --post <pr>` after its verdict (see [review] at the end for whose marker
# counts). A bot review that lands after the merge still gets its findings
# fixed or answered, in a follow-up PR.
#   never                An agent never merges. It reports the PR ready and
#                        stops; a human merges.
#
# Whichever is set, both directions are failures: merging past what it allows,
# and stopping to ask a question this file already answers. Do not set a policy
# nothing in the repo can ever satisfy — it gets waved through, and then it
# stays waved through on the day it starts meaning something again.
#
# A fresh install starts at `never` (#597): until someone answers the setup
# interview, nothing but a human merges agent-written code to the default
# branch. Pick one of the others once you know what your CI and reviewers
# actually check. (Upgrades never rewrite this file; a repo that already has a
# value keeps it, and a file with no key at all still reads as `after-ci`.)
merge-policy = "never"

# Shell command run before any task PR is opened; a non-zero exit means no PR.
# Point it at everything your repo actually checks, not just lint — whatever is
# not named here is enforced by nobody. `"none"` records that this repo has no
# gate; empty means nobody has decided yet, and `/init` says so until someone does.
#   host-gate = "make lint test evidence"
host-gate = ""

# The fast, change-scoped slice of the gate above: lint/typecheck the changed
# files, run the tests the change selects. `open_task_pr.sh <task> --preflight`
# runs it, and so does every review round after the first
# (claude-arsenal/bin/fast_gate.sh, which exports ARSENAL_CHANGED_FILES), so the
# full host gate runs once before the PR and once before merge, not per push.
# Empty = review rounds fall back to the full host gate. Include the part that
# touches the repo's own files (a file count, a gate-coverage sweep): the
# archive moves those out from under the real host gate.
#   preflight-gate = 'make lint FILES="$ARSENAL_CHANGED_FILES" && make verify-gates'
preflight-gate = ""

# Shell command that installs this repo's dependencies, run once in a fresh
# worktree before the first gate (claude-arsenal/bin/host_setup.sh). Empty = no
# setup step. A worktree is a checkout: it carries tracked files and none of
# what an install produces, so without this the first gate a worker runs fails
# on a missing tool and every worker works that out for itself.
#   host-setup = "npm ci && uv sync"
host-setup = ""

# How hard the pre-PR adversarial review binds when a TASK PR is opened — a
# reviewer with no history of the change reads it first
# (claude-arsenal/bin/adversarial_review.sh). The gates above prove the repo
# still works; only this one can tell whether the change is the change that was
# asked for. Read by open_task_pr.sh only: the execution, github and ship skills
# run the same gate as a step of their own workflow and do not consult this.
#   warn      Open the task PR either way, and state the outcome in its body.
#   required  No clearing verdict for this exact tree, no task PR.
#   off       Do not check, write nothing in the body.
pre-pr-review = "warn"

# Test discipline and what /session-end leaves behind are set in this repo's
# own CLAUDE.md, with an HTML comment marker — `<!-- test-discipline: test-after -->`
# and `<!-- session-end: handoff=no -->`. They were listed here too, and
# nothing read the copy.

# The skills-listing character budget the auditor enforces. Raise it if your
# surface's real budget differs, rather than deleting skills to fit a number
# that is not yours.
listing-budget = 8000

# Auto-compact threshold in tokens, written into .claude/settings.json as
# `autoCompactWindow`. 0 = no opinion: leave the harness default alone, and
# leave any autoCompactWindow already in settings.json untouched.
#
# The biggest lever there is on what a fleet costs, and it reads backwards.
# A turn is charged for the context it carries, not the tokens it writes —
# nine sessions in one day read 438M tokens to write 1.3M. Raising the window
# to "avoid filling up" raises the floor every turn pays. The same turns
# replayed at lower caps: 500k -> 453M, 300k -> 387M, 200k -> 287M, 120k -> 186M.
#
# Too low is a real cost too: sessions compact mid-task and re-read what they
# dropped. Set a value, then check it against what actually happened with
# `python3 claude-arsenal/scripts/usage_report.py --since <date>`.
#   context-window = 200000
context-window = 0

# Which skill sections this repo installs. Written by `/init` from the profile
# you picked ("what kind of project is this?"), as a [skills] table below.
#
# Every installed skill costs a row in the resident skills listing of every
# session, forever, whether or not it ever triggers — so a repo that never
# touches Python should not be carrying five Python skills. Flip a value and
# the next `/init` (which the session protocol runs anyway) adds or prunes the
# skills for that section.
#
#   workflow  explore-idea, specify, design, execution, review, ship,
#             gate-check, proofsheet
#   python    python-bootstrap, pypi-release, coverage-gaps, dep-upgrade,
#             mutmut-report, pin-check
#
# The core section — init, queue-next, queue-add, queue-status, github,
# session-end — is always installed and is not listed: the vendored session
# protocol names those skills directly, so switching one off would break every
# session rather than save anything worth saving.

# Which model runs what. An alias Claude Code resolves (opus | sonnet | haiku)
# or a full model id.
#
# workers is enforced: the orchestrator resolves it and passes it as each
# dispatch's own model argument, so it governs every worker subagent in the
# session.
#
# reviewers governs the pre-PR adversarial reviewer the same way. Empty means
# "no separate opinion" and falls back to workers — set it when you want cheap
# implementers and a stronger reader, which is the usual split.
#
# orchestrator is advisory — a session cannot change the model it is already
# running as. It is read at session start and reported when the running model
# is not the one named here. Leave it empty for "no opinion".
#
# Keep table headers at the end of this file: a bare key written after one
# lands inside the table instead of at the top level.
[models]
orchestrator = ""
workers = "sonnet"
reviewers = ""

# Who may clear a PR as its second reader, for the review half of merge-policy.
# A reviewer that cannot approve on GitHub (it posts with the PR author's
# credential) records its verdict as a comment marker —
# `claude-arsenal/bin/adversarial_review.sh marker --post <pr>` — and this
# decides whether a CLEAR marker from the author's own login counts.
#
#   distinct-session  (default) It does when the marker names a reviewer
#                     session that is none of the sessions in the PR's
#                     `Claude-Session:` commit trailers. For a fleet where every
#                     session shares one credential. A marker with no session,
#                     or one an implementer used, never clears. Known gap: a
#                     subagent reports its parent's session id, so the reviewer
#                     has to run as its own session, not as a subagent of the
#                     implementer.
#   distinct-login    It never does: the marker must come from another login.
#                     Set this when the second reader is a person or a bot
#                     account posting on its own login.
#
# A BLOCK marker blocks the head it names under either value.
#
# preset decides who approves a PR by its risk tier (review_policy.py explain
# prints the effective flow). Empty = merge-policy alone, as before:
#   solo-trust  agent merges every tier; high-risk merges flagged to ratify
#   solo-gated  a human approves medium- and high-risk PRs
#   team        agent review on low, 1 human on medium, 2 on high
#   manual      no agent merges
# always-human-paths: globs that always need a human, whatever the preset.
# approval-low / approval-medium / approval-high override one preset row:
# auto | agent | human:<N> | human-after.
[review]
reviewer-identity = "distinct-session"
preset = ""
"""

# Permissive on purpose: until the probe runs, every `surface:` task stays
# eligible. `access:` capabilities are deliberately absent — they gate work a
# session may genuinely be unable to do, so they are granted by the probe or by
# naming one at /queue-next, never by a default nobody chose.
# Deny by default. A session runs on exactly ONE surface, so claiming cli, web
# and cloud at once was not permissive — it was false, and every task gated on
# `requires: [surface:cli]` became selectable on the web, where it cannot run.
# An undetected surface promises nothing; `bin/detect_surface.sh` overwrites this
# with what the surface actually offers, and until it has, a task that declares a
# requirement waits instead of being handed to a surface that may not meet it.
# Tasks with no `requires:` are unaffected — an empty requirement set is a subset
# of every profile, this one included.
DEFAULT_SURFACE_PROFILE = {
    "surface": "unknown",
    "capabilities": [],
}

WORKSPACE_SPEC_STUB = """\
# {name}: Specification

<!-- Written by /specify -->
"""

WORKSPACE_PLAN_STUB = """\
# {name}: Plan

<!-- Written by /design -->
"""

WORKSPACE_CONTEXT_STUB = """\
# {name}: Context

<!-- ≤200-word worker brief — written by /specify in workspace mode -->
"""

WORKSPACE_HANDOVER_STUB = """\
# {name}: Session Handover

<!-- Written at session end. A new session reading this file can resume
     without additional context. -->

## Last task

- **ID**: <!-- e.g. lo-a3f8 -->
- **Title**: <!-- task title -->
- **Status at handover**: <!-- open | in_progress | done | blocked -->

## What was done this session

<!-- One-paragraph summary. Include commit SHAs if relevant. -->

## What remains

<!-- Bulleted list of sub-tasks or acceptance-criteria items not yet met. -->

## How to continue

1. Read `claude-arsenal/references/worker-loop.md` for the worker loop algorithm.
2. Fetch the `arsenal:task` issues, then run
   `claude-arsenal/scripts/task_select.py --issues <file>` for the next task.
3. Claim it with `claude-arsenal/bin/claim_task.sh <task_id>`; `lost` means
   another session has it, so take the next one.
"""

OVERVIEW_HEADER = """\
# Project Overview

<!-- ≤100-word project description. Updated by /init --workspace. -->

## Workspaces

| Name | Root | Spec | Plan |
|------|------|------|------|
"""

# The bundle ships in this skill's assets/. The copy of this skill vendored into a
# host's .claude/skills/init/ leaves assets/ out (#776): it would duplicate the
# installed claude-arsenal/ file for file. That copy reads the installed bundle.
# skills/init/scripts/init.py -> skills/init -> skills/init/assets
_SKILL_DIR = Path(__file__).resolve().parent.parent
_BUNDLE_DIR = _SKILL_DIR / "assets"
if not _BUNDLE_DIR.is_dir() and _SKILL_DIR.parent.parent.name == ".claude":
    _BUNDLE_DIR = _SKILL_DIR.parent.parent.parent / "claude-arsenal"

# Top-level folders of a shipped skill that are not vendored with it. init's
# assets/ is the bundle itself, which /init installs at claude-arsenal/.
_NOT_VENDORED = {"init": ("assets",)}


def _vendor_ignore(src: Path, skip: tuple[str, ...]) -> Callable[[str, list[str]], set[str]]:
    """copytree ignore: caches anywhere, and `skip` folders at the top of `src`."""
    caches = shutil.ignore_patterns("__pycache__", "*.pyc", "*.pyo")

    def ignore(d: str, names: list[str]) -> set[str]:
        top = set(skip) & set(names) if Path(d) == src else set()
        return set(caches(d, names)) | top

    return ignore


def _bundle_dir(override: Path | None = None) -> Path:
    path = override or _BUNDLE_DIR
    if not path.is_dir():
        sys.exit(f"init: bundle not found at {path}")
    return path


def _locally_modified(path: Path) -> bool:
    """True when git reports uncommitted changes to tracked content at `path`.

    The refresh used to overwrite (and the skill vendoring rmtree) whatever was
    there, so an edit nobody had committed yet was destroyed with no message and
    no way back. Untracked files do not count: a first install that was never
    committed is init's own output, not someone's work. Outside git, or when git
    cannot answer, nothing counts as modified — the old behaviour.
    """
    try:
        out = subprocess.run(
            [
                "git",
                "-C",
                str(path if path.is_dir() else path.parent),
                "status",
                "--porcelain",
                "--",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    if out.returncode != 0:
        return False
    return any(line and not line.startswith("??") for line in out.stdout.splitlines())


_JUNK_FILES = (".DS_Store", "Thumbs.db", "desktop.ini")


def _untracked_additions(path: Path, src: Path | None = None) -> bool:
    """True when a committed folder at `path` holds files git does not track.

    `_locally_modified` skips untracked files so an install nobody committed yet
    still refreshes. But once the folder is committed, an untracked file inside it
    was added by someone, and refreshing removes the tree and recopies it — the
    file is lost (#770). A wholly untracked folder is init's own output and does
    not count; neither do caches, OS/editor junk, or a file `src` (the shipped
    skill) also has — that one is init's own copy, not yet committed.
    """

    def git(*args: str) -> str | None:
        try:
            out = subprocess.run(
                ["git", "-C", str(path), *args, "--", str(path)],
                capture_output=True,
                text=True,
                timeout=10,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        return out.stdout if out.returncode == 0 else None

    if not path.is_dir() or not (git("ls-files") or "").strip():
        return False
    # Run from inside `path`, ls-files prints paths relative to it.
    others = git("ls-files", "--others", "--exclude-standard") or ""
    for rel in others.splitlines():
        name = rel.rsplit("/", 1)[-1]
        if not rel or "__pycache__/" in rel or name in _JUNK_FILES:
            continue
        if name.endswith((".pyc", ".pyo", ".swp", ".swo", "~")):
            continue
        if src is not None and (src / rel).is_file():
            continue
        return True
    return False


def _same_tree(src: Path, dst: Path, skip: tuple[str, ...] = ()) -> bool:
    """`dst` holds exactly `src`'s files (ignoring the vendor marker and caches).

    `skip` names top-level folders of `src` that are not copied, so they are left
    out of `src`'s side only: a `dst` that still holds one is not the same tree.
    """

    def files(root: Path, skip: tuple[str, ...] = ()) -> dict[str, str]:
        return {
            f.relative_to(root).as_posix(): _content_sha(f)
            for f in root.rglob("*")
            if f.is_file()
            and "__pycache__" not in f.parts
            and f.suffix not in (".pyc", ".pyo")
            and f.name != _VENDOR_MARKER
            and f.relative_to(root).parts[0] not in skip
        }

    return files(src, skip) == files(dst)


def _keep_local(rel: str) -> None:
    # Printed even under --silent: this is the one refresh outcome that needs a person.
    print(f"  MODIFIED LOCALLY — left as is: {rel}; commit or discard it, then re-run init")


def _content_sha(path: Path) -> str:
    """SHA-256 of a file's content, with newlines normalised to LF.

    Not a byte hash: on Windows with `core.autocrlf=true` — the Git for Windows
    default — the working copy holds CRLF where the bundle ships LF, so a byte
    comparison calls every vendored file stale. One consumer's 4.4.0 -> 4.16.0
    update reported 95 files refreshed of which 38 had no content change at all,
    which is exactly the report a consumer reads to tell a real update from noise.
    """
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def _has_shebang(path: Path) -> bool:
    """True when the file begins with a #! shebang (i.e. it is a script)."""
    try:
        with path.open("rb") as fh:
            return fh.read(2) == b"#!"
    except OSError:
        return False


# Host-owned bundle paths the init only SCAFFOLDS: a template is written once
# when absent, but NEVER overwritten on re-run — these hold live host data
# (AGENTS.md marks session/ and project/ "host-owned; never touched by /init
# re-run"). Clobbering them wipes the consumer's handover and plans on every
# `init --silent` at session start. Only session/ ships a template today;
# project/ is listed defensively so a future bundle file under it can't
# introduce the same data loss.
_SCAFFOLD_ONCE = ("session/", "project/")


def _refresh_bundle(bundle: Path, target: Path, silent: bool = False) -> None:
    """Copy bundle files into target, refreshing only stale files.

    Files under a _SCAFFOLD_ONCE prefix are written only when absent and left
    untouched if they already exist (host-owned live data, not bundle content).
    """
    previous = _read_manifest(target)
    for src in bundle.rglob("*"):
        if src.is_dir() or "__pycache__" in src.parts or src.suffix in (".pyc", ".pyo"):
            continue
        rel = src.relative_to(bundle)
        dst = target / rel
        if rel.as_posix().startswith(_SCAFFOLD_ONCE) and dst.exists():
            if not silent:
                print(f"  preserved (host-owned): {rel}")
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists() and _content_sha(src) == _content_sha(dst):
            if not silent:
                print(f"  up to date: {rel}")
        elif dst.exists() and _locally_modified(dst):
            _keep_local(rel.as_posix())
        else:
            shutil.copy2(src, dst)
            # copy2 already mirrors the source mode; restore +x only for files
            # that are actually scripts (a #! shebang) in case the checkout
            # dropped the bit. Keying off a missing suffix would make arbitrary
            # extensionless data files executable.
            if _has_shebang(src):
                dst.chmod(dst.stat().st_mode | 0o111)
            print(f"  refreshed:  {rel}")
    _prune_bundle(bundle, target, previous)
    _write_manifest(bundle, target)


# Directories the bundle owns outright: everything upstream ships for them lands
# there. `references/` is swept for the same reason as the script dirs: a retired
# reference left behind is protocol the bundle no longer means, sitting in the
# tree a session reads on demand.
_PRUNABLE_DIRS = ("bin", "scripts", "references")

# Every bundle-relative path this install wrote, read back by the next one.
# It is what makes "upstream no longer ships it" distinguishable from "upstream
# never shipped it": the sweep below deletes only files a previous install is on
# record as having put there.
_MANIFEST = ".arsenal-manifest"
_RETIRED_DIR = ".retired"


def _bundle_files(bundle: Path) -> list[str]:
    return sorted(
        p.relative_to(bundle).as_posix()
        for p in bundle.rglob("*")
        if p.is_file() and "__pycache__" not in p.parts and p.suffix not in (".pyc", ".pyo")
    )


# Prefix of the manifest's provenance line. A `#` comment so the path list stays
# readable by anything that only knows how to read paths.
_SOURCE_PREFIX = "# source: "


def _bundle_source_url(bundle: Path, target: Path) -> str | None:
    """Where this bundle came from, or None when nothing on disk says.

    A NON-SUBTREE install leaves no `arsenal` remote by definition, and until
    this was written nothing else in the vendored tree named upstream either --
    no URL in AGENTS.md, in .bundle-version, or in any vendored script. A
    consumer who fell twelve minor versions behind had no way to start the
    update from inside their own repo; the URL had to be asked for.

    Two routes, because there are two ways to install:

      * the clone route (docs/INSTALL.md, cloud/CI) runs init.py from a checkout
        of the marketplace, so the checkout's own `origin` is the answer;
      * the CLI plugin route runs it from `~/.claude/plugins/cache/<market>/...`,
        which is a plain copy -- but `~/.claude/plugins/marketplaces/<market>`
        beside it is the git clone that copy was made from.

    A third case is not an install route: the copy vendored INTO the host
    (`.claude/skills/init/`), which the
    session-start refresh runs every session. There `git -C` walks up to the
    host's work tree and answers with the host's own `origin` (#480, #483), so a
    checkout whose root is the target's root is never asked.
    """

    def _git(repo: Path, *args: str) -> str | None:
        try:
            out = subprocess.run(
                ["git", "-C", str(repo), *args],
                capture_output=True,
                text=True,
                check=False,
            )
        except OSError:
            return None
        text = out.stdout.strip()
        return text if out.returncode == 0 and text else None

    def _origin(repo: Path) -> str | None:
        url = _git(repo, "remote", "get-url", "origin")
        # The manifest is committed: never record a token from `https://user:tok@host`.
        return re.sub(r"^([a-z+]+://)[^/@]*@", r"\1", url) if url else None

    top = _git(bundle, "rev-parse", "--show-toplevel")
    if (
        top
        and Path(top).resolve()
        == Path(_git(target, "rev-parse", "--show-toplevel") or target).resolve()
    ):
        return None

    if url := _origin(bundle):
        return url

    parts = bundle.resolve().parts
    if "plugins" in parts:
        i = len(parts) - 1 - parts[::-1].index("plugins")
        if parts[i + 1 : i + 2] == ("cache",) and len(parts) > i + 2:
            marketplace = Path(*parts[: i + 1]) / "marketplaces" / parts[i + 2]
            return _origin(marketplace)
    return None


def _read_manifest(target: Path) -> set[str] | None:
    """What the previous install wrote, or None when there is no record of it."""
    try:
        text = (target / _MANIFEST).read_text(encoding="utf-8")
    except OSError:
        return None
    return {line.strip() for line in text.splitlines() if line.strip() and not line.startswith("#")}


def manifest_source_url(target: Path) -> str | None:
    """The upstream URL a previous install recorded, if it recorded one."""
    try:
        text = (target / _MANIFEST).read_text(encoding="utf-8")
    except OSError:
        return None
    for line in text.splitlines():
        if line.startswith(_SOURCE_PREFIX):
            return line[len(_SOURCE_PREFIX) :].strip() or None
    return None


def _write_manifest(bundle: Path, target: Path) -> None:
    lines = _bundle_files(bundle)
    # Keep whatever a previous install recorded when this one cannot tell: a
    # cache copy with no git beside it should not erase a URL a clone install
    # already wrote.
    url = _bundle_source_url(bundle, target) or manifest_source_url(target)
    if url:
        lines = [_SOURCE_PREFIX + url, *lines]
    (target / _MANIFEST).write_text("\n".join(lines) + "\n", encoding="utf-8")


def _prune_bundle(bundle: Path, target: Path, previous: set[str] | None) -> None:
    """Retire installed bundle files upstream no longer ships.

    Refreshing by checksum updates and adds, but never removed — so an upgrade
    left every retired script sitting in the bundle, still executable. Those are
    not inert leftovers: they are the previous architecture, and a session that
    finds `claim.sh` can still run it against a queue that is no longer the
    board.

    Inside a swept directory only files `previous` records are deleted. Nothing
    marks `claude-arsenal/bin/` as upstream-owned, so a consumer putting their
    own `my-helper.sh` there is doing the obvious thing — and the sweep used to
    unlink it on the next `init.py --silent`, which is every session start. A
    host file was never in the manifest, so it is now left alone.

    `previous` is None only on the first upgrade from a release that wrote no
    manifest. With no ownership record to consult, an unshipped file is MOVED to
    `.retired/` rather than deleted: the old architecture stops being runnable
    either way, and anything the old sweep would have destroyed is recoverable
    at a named path. From the next run on, the manifest decides.

    The walk is recursive. It used to `continue` on anything that was not a
    file, so a retired script under `scripts/lib/` was skipped rather than
    retired — the function's stated purpose silently not happening.
    """
    for dirname in _PRUNABLE_DIRS:
        src_dir, dst_dir = bundle / dirname, target / dirname
        if not dst_dir.is_dir():
            continue
        shipped = set(_bundle_files(src_dir)) if src_dir.is_dir() else set()
        for installed in sorted(dst_dir.rglob("*")):
            if not installed.is_file():
                continue
            rel = installed.relative_to(dst_dir).as_posix()
            if rel in shipped:
                continue
            if previous is None:
                dest = target / _RETIRED_DIR / dirname / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(installed), str(dest))
                print(f"  retired to {_RETIRED_DIR}/ (no longer shipped): {dirname}/{rel}")
            elif f"{dirname}/{rel}" in previous and _locally_modified(installed):
                _keep_local(f"{dirname}/{rel}")
            elif f"{dirname}/{rel}" in previous:
                installed.unlink()
                print(f"  removed (no longer shipped): {dirname}/{rel}")


def _parse_version(text: str) -> tuple[int, ...] | None:
    """(major, minor, patch), or None when this is not a plain numeric version.

    None means "cannot compare", and the caller then behaves as it always did:
    a hand-edited or pre-release marker must not be able to wedge an install shut.
    """
    parts = text.strip().split(".")
    if len(parts) != 3 or not all(part.isdigit() for part in parts):
        return None
    try:
        return tuple(int(part) for part in parts)
    except ValueError:
        # CPython caps int() on very long digit strings. A garbage marker is
        # "cannot compare", never a crash in the one step every session runs.
        return None


_CHANGELOG_MAX_ENTRIES = 5
_CHANGELOG_HEADING = re.compile(r"(?m)^## \[(\d+\.\d+\.\d+)\][^\n]*\n")


def _changelog_since(bundle: Path, installed_ver: str, bundle_ver: str) -> str:
    """Bundle CHANGELOG.md entries newer than installed_ver, up to bundle_ver.

    "" when there is no changelog yet, no entry falls in that range, or either
    version fails to parse — this is an enhancement to the upgrade banner below,
    never a reason to withhold it, so every failure here is silent, not fatal.
    """
    changelog = bundle / "CHANGELOG.md"
    if not changelog.is_file():
        return ""
    since, upto = _parse_version(installed_ver), _parse_version(bundle_ver)
    if since is None or upto is None:
        return ""
    try:
        text = changelog.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return ""
    parts = _CHANGELOG_HEADING.split(text)
    entries: list[tuple[tuple[int, ...], str, str]] = []
    for i in range(1, len(parts), 2):
        version = _parse_version(parts[i])
        body = parts[i + 1].strip() if i + 1 < len(parts) else ""
        if version is not None and since < version <= upto and body:
            entries.append((version, parts[i], body))
    entries.sort(reverse=True)
    # Capped for the same reason as check_update.sh: a far-behind consumer would
    # otherwise get the whole file printed into the session.
    shown, rest = entries[:_CHANGELOG_MAX_ENTRIES], entries[_CHANGELOG_MAX_ENTRIES:]
    out = "\n\n".join(f"## {ver}\n{body}" for _, ver, body in shown)
    if rest:
        out += f"\n\n… {len(rest)} older entries (back to {rest[-1][1]}) — see {changelog}"
    return out


# Where released versions are tagged. `_check_bundle_version` only compares the
# host against THIS copy of init, so a plugin cache frozen at an old release
# reported "up to date" forever: one host was bootstrapped from 2.5.0 while
# upstream was at 4.23.0 (#462). Third-party marketplaces do not auto-update by
# default, so nothing else would ever notice.
_UPSTREAM_URL = "https://github.com/nuncaeslupus/claude-arsenal"
_UPSTREAM_CACHE_TTL = 6 * 3600  # one `git ls-remote` per six hours, not per session
# A failed lookup is cached too, for less time: offline or behind a proxy that
# drops github.com, retrying on every session start would pay the timeout each time.
_UPSTREAM_FAIL_TTL = 3600


def _update_commands(latest: str) -> str:
    """How to move the CLI plugin to release `latest` — by its tag, not the tip of main.

    Tags are the release gate: `tag-release` tags only a merge whose CI went green,
    and check_update.sh updates to nothing else. A marketplace added
    without a ref follows `main` and receives every merge, tagged or not, so the
    documented route pins the marketplace to the tag (#613). The unpinned commands
    still work for an install that was added that way, and are shown second.
    """
    url = os.environ.get("ARSENAL_UPSTREAM_URL", _UPSTREAM_URL)
    if url.startswith("https://github.com/") and not url.endswith(".git"):
        url += ".git"
    return (
        "claude plugin marketplace remove claude-arsenal\n"
        f"    claude plugin marketplace add {url}#v{latest}\n"
        "    claude plugin install core@claude-arsenal\n"
        "  (a marketplace added without a #ref tracks main instead: "
        "claude plugin marketplace update claude-arsenal && "
        "claude plugin update core@claude-arsenal)\n"
        "  then restart Claude Code and run /arsenal-init."
    )


def _latest_upstream_version() -> str | None:
    """The newest `v*` tag upstream, or None when it cannot be learned.

    Cached under ~/.cache so a session start pays for the network at most once
    per TTL. Offline, a missing `git`, or `ARSENAL_UPSTREAM_CHECK=0` all answer
    None — an unknown upstream is never a reason to block an install.
    """
    if os.environ.get("ARSENAL_UPSTREAM_CHECK", "1") == "0":
        return None
    url = os.environ.get("ARSENAL_UPSTREAM_URL", _UPSTREAM_URL)
    cache = Path.home() / ".cache" / "claude-arsenal" / "upstream-latest"
    try:
        cached_url, cached_ver = cache.read_text(encoding="utf-8").split()
        ttl = _UPSTREAM_FAIL_TTL if cached_ver == "-" else _UPSTREAM_CACHE_TTL
        if cached_url == url and time.time() - cache.stat().st_mtime < ttl:
            return None if cached_ver == "-" else cached_ver
    except (OSError, ValueError):
        pass
    latest: str | None = None
    try:
        out = subprocess.run(
            ["git", "ls-remote", "--tags", "--refs", url, "v*"],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        out = ""
    tags = [line.rsplit("refs/tags/v", 1)[-1] for line in out.splitlines() if "refs/tags/v" in line]
    parsed = [(v, _parse_version(v)) for v in tags]
    ranked = [(p, v) for v, p in parsed if p]
    if ranked:
        latest = max(ranked)[1]
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(f"{url} {latest or '-'}\n", encoding="utf-8")
    except OSError:
        pass
    return latest


def _check_upstream(bundle: Path, first_install: bool, allow_stale: bool) -> bool:
    """Warn when this init is older than the newest release; False = refuse.

    A first install from a stale copy is refused unless `allow_stale`: that is
    where a stale bundle does the most damage, seeding a new repo with behaviour
    that has since been fixed. On an existing repo it is a banner only.
    """
    ver_path = bundle / ".bundle-version"
    if not ver_path.exists():
        return True
    ours = ver_path.read_text(encoding="utf-8").strip()
    latest = _latest_upstream_version()
    ours_p, latest_p = _parse_version(ours), _parse_version(latest or "")
    if not (ours_p and latest_p and latest_p > ours_p):
        return True
    # A set-up repo updates itself (#776); only a first install needs a newer copy
    # of the installer it is running.
    how = (
        f"  Update the plugin to the release tag:\n    {_update_commands(str(latest))}"
        if first_install
        else "  Update this repo: bash claude-arsenal/bin/check_update.sh"
    )
    print(f"ARSENAL OUTDATED: this init is {ours}, the latest release is {latest}.\n{how}")
    if first_install and not allow_stale:
        print(
            f"init: refusing to bootstrap a new repo from {ours} — "
            "pass --allow-stale to do it anyway."
        )
        return False
    return True


def _check_bundle_version(bundle: Path, arsenal: Path) -> tuple[str, str] | None:
    """Print an upgrade banner; REPORT a downgrade instead of performing one.

    Returns (installed, bundle) when the host's committed bundle is newer than
    this skill's vendored copies, and None otherwise. That direction used to be
    invisible: the refresh is by checksum, so an older vendored copy differs from
    a newer installed one exactly as a newer copy does, and step 0b — which a
    session runs before it knows what kind of session it is — quietly replaced
    upstream fixes with the versions that predate them. A session that trusts it
    then ships the regression inside whatever PR it opens next (#220).
    """
    bundle_ver_path = bundle / ".bundle-version"
    installed_ver_path = arsenal / ".bundle-version"
    if not bundle_ver_path.exists() or not installed_ver_path.exists():
        return None
    bundle_ver = bundle_ver_path.read_text(encoding="utf-8").strip()
    installed_ver = installed_ver_path.read_text(encoding="utf-8").strip()
    if installed_ver == bundle_ver:
        return None
    installed_parsed, bundle_parsed = _parse_version(installed_ver), _parse_version(bundle_ver)
    if installed_parsed and bundle_parsed and installed_parsed > bundle_parsed:
        return installed_ver, bundle_ver
    print(f"Upgrading claude-arsenal bundle: {installed_ver} → {bundle_ver}")
    changelog = _changelog_since(bundle, installed_ver, bundle_ver)
    if changelog:
        print(f"\nWhat's new:\n\n{changelog}\n")
    return None


_STATUSLINE_SCRIPT = "claude-arsenal/bin/statusline_capture.sh"


def _has_personal_statusline() -> bool:
    """Whether ~/.claude/settings.json carries a statusLine of the person running init."""
    try:
        personal = json.loads((Path.home() / ".claude" / "settings.json").read_text("utf-8"))
    except (OSError, ValueError, RuntimeError):
        return False
    return isinstance(personal, dict) and "statusLine" in personal


def _skip_statusline(enabled: bool) -> None:
    why = "--no-statusline" if not enabled else "you already have a personal statusLine"
    print(f"  settings.json: statusLine not registered ({why}); the token-budget stop is off")


def _register_statusline(repo_path: Path, enabled: bool = True) -> None:
    """Register statusline_capture.sh as the host statusLine command.

    Writes/merges .claude/settings.json. A user's existing statusLine is never
    clobbered — the budget guard is best-effort and must not override a custom
    status line the user already configured. That includes a personal one in
    ~/.claude/settings.json: project settings win over user settings and this
    file is committed, so registering here would replace it for every
    contributor (#610). `--no-statusline` opts out outright.
    """
    settings_path = repo_path / ".claude" / "settings.json"
    block = {
        "type": "command",
        "command": _hook_command(_STATUSLINE_SCRIPT),
    }
    legacy = {**block, "command": _legacy_hook_command(_STATUSLINE_SCRIPT)}
    if settings_path.exists():
        try:
            settings = json.loads(settings_path.read_text(encoding="utf-8"))
            if not isinstance(settings, dict):
                settings = {}
        except json.JSONDecodeError:
            print("  settings.json: unparseable — skipping statusLine registration")
            return
        # A relative statusLine an earlier init wrote is ours to upgrade (#468).
        if "statusLine" in settings and settings["statusLine"] != legacy:
            print("  settings.json: statusLine already set — skipping")
            return
        if not enabled or _has_personal_statusline():
            return _skip_statusline(enabled)
        settings["statusLine"] = block
    else:
        if not enabled or _has_personal_statusline():
            return _skip_statusline(enabled)
        settings = {"statusLine": block}

    settings_path.parent.mkdir(parents=True, exist_ok=True)
    settings_path.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")
    print("  settings.json: registered statusLine (statusline_capture.sh)")


def _read_context_window(config: Path) -> int:
    """The `context-window` key from arsenal/config.toml, or 0 when unset.

    Reads the file directly rather than shelling out to arsenal_config.py: on a
    fresh install the vendored scripts are not in place yet, and an installer
    that depends on its own output cannot run the first time.

    Out-of-range and wrong-typed values return 0 rather than exiting. The
    validator in arsenal_config.py is where a bad value is reported loudly — it
    runs on every read, so the consumer hears about it — and stopping the whole
    install over a settings key nobody has typed yet is the wrong trade.
    """
    if not config.is_file():
        return 0
    try:
        raw = tomllib.loads(config.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError):
        return 0
    value = raw.get("context-window", 0)
    if type(value) is not int or not 100_000 <= value <= 1_000_000:
        return 0
    return value


def _register_context_window(repo_path: Path, window: int) -> None:
    """Propagate `context-window` into .claude/settings.json as autoCompactWindow.

    Unlike statusLine, an existing value IS overwritten — but only when the host
    has set the key. The two cases are deliberately asymmetric. statusLine is
    something a user picked for themselves and `/init` is a guest there; this
    value is *derived*, in the same sense `make sync-version` propagates
    `.bundle-version`: `arsenal/config.toml` is where the host states it once,
    and a settings.json that disagrees is drift, not a second opinion.

    With the key unset (0) nothing is touched at all — including any
    autoCompactWindow already in the file. Opting out of the lever must not be a
    way of silently deleting a setting the repo configured by hand.
    """
    if window <= 0:
        return
    settings_path = repo_path / ".claude" / "settings.json"
    settings = _read_settings(settings_path)
    if settings is None:
        print("  settings.json: unparseable — skipping autoCompactWindow")
        return
    if settings.get("autoCompactWindow") == window:
        return
    settings["autoCompactWindow"] = window
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    settings_path.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")
    print(f"  settings.json: autoCompactWindow = {window:,} (from arsenal/config.toml)")


# --- vendoring --------------------------------------------------------------
# Vendoring is the only mechanism that reaches every surface. A cloud session
# runs on a fresh clone and never sees ~/.claude/, and — verified against a live
# session, not inferred from docs — it does not act on a repo's
# `extraKnownMarketplaces` / `enabledPlugins` either: skills there arrive by
# account-level sync, and the web runtime never fetches a git marketplace at
# session start. What it does read is `.claude/skills/` and the hooks in
# `.claude/settings.json`, both of which are part of the clone.
#
# So the skills are copied in, and the gate that plugin hooks would otherwise
# provide is written into settings.json alongside them.
_MARKETPLACE = "claude-arsenal"
_VENDOR_MARKER = ".arsenal-vendored"
_GATE_HOOK = "claude-arsenal/bin/check_skill_workshop_loaded.sh"
_MARK_HOOK = "claude-arsenal/bin/mark_skill_workshop_loaded.sh"
_MARK_PROMPT_HOOK = "claude-arsenal/bin/mark_skill_workshop_loaded_from_prompt.sh"
# Not part of the skill-edit gate, registered beside it for the same reason: a
# settings hook is the only kind that reaches a cloud session. It keys on the
# path, so a spec or plan another plugin's skill wrote gets the reminder too.
_READER_HOOK = "claude-arsenal/bin/reader_hook.sh"
# Also beside it: after compaction, re-injects the active task's Resume notes and
# `git status`, the state a summary loses first. Silent when there are no notes.
# Its `record` mode, on edits, remembers which notes file each session is on;
# its `instruct` mode, before compaction, asks the summary to keep the same state
# for a session that has no notes file.
_COMPACT_HOOK = "claude-arsenal/bin/compact_resume.sh"
# Also beside it: at Stop, runs the declared gate over changes it has not passed
# and blocks the stop (exit 2) on failure. Reads `stop-gate`; a repo with no
# gate declared is unaffected.
_STOP_HOOK = "claude-arsenal/bin/stop_gate.sh"

# Starter `permissions.deny` rules, written when `deny-rules` is true (default).
# Each one names an action a session cannot take back: discarding uncommitted
# work, rewriting a remote branch, reading a local secret. Deny rules run before
# auto mode's classifier and before allow rules, so they hold in every mode.
# Deliberately narrow: `git push --force *` leaves `--force-with-lease` alone,
# and nothing here blocks a vendored script that runs the same command itself.
# A starting set, not a policy: the host adds its own beside these, and init
# only ever adds or removes the exact strings in this list.
_DENY_RULES: tuple[str, ...] = (
    "Bash(git reset --hard *)",
    "Bash(git push --force *)",
    "Bash(git push -f *)",
    "Bash(git clean -f*)",
    "Bash(git checkout -- *)",
    "Read(./.env)",
    "Read(./.env.local)",
    "Read(./.env.*.local)",
    "Read(~/.ssh/**)",
    "Read(~/.aws/credentials)",
)


def _hook_command(script: str) -> str:
    """The settings.json command that runs `script`, anchored at the project root.

    A relative `bash claude-arsenal/bin/…` resolves against the session's cwd, so
    once a session `cd`s into a subdirectory the hook fails — on every Bash call,
    for the gate (#468). `$CLAUDE_PROJECT_DIR` is set for hooks; the `:-.`
    fallback keeps a runner that does not set it where it was before.
    """
    return f'bash "${{CLAUDE_PROJECT_DIR:-.}}"/{script}'


def _legacy_hook_command(script: str) -> str:
    """The relative spelling init wrote before #468, migrated on the next run."""
    return f"bash {script}"


def _read_settings(settings_path: Path) -> dict | None:
    """Parse .claude/settings.json, or None when it exists and is unparseable."""
    if not settings_path.exists():
        return {}
    try:
        settings = json.loads(settings_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None
    return settings if isinstance(settings, dict) else {}


def _source_skills_dir() -> Path:
    """The skills/ directory this script's own skill lives in.

    Works from the plugin cache and from a vendored copy alike: init is always
    `<skills>/init/scripts/init.py`, so its grandparent is the library to copy.
    """
    return Path(__file__).resolve().parent.parent.parent


# ---------------------------------------------------------------------------
# Sections — which skills a repo actually installs.
#
# Every vendored skill costs the same two things in every session forever: a
# `name` + `description` row in the resident skills listing, and a share of the
# 8000-char listing budget the auditor enforces. A repo that never touches
# Python paid for five Python skills anyway, because vendoring was all-or-
# nothing. Sections make that a choice.
#
# A section is declared per skill in SKILL.md frontmatter (`section:`, under
# `metadata:` by convention). A skill that names none is `core`.
#
#   core      the bundle itself — the installer, the queue engine, and the two
#             skills the vendored AGENTS.md protocol names by hand. Never
#             toggleable: switching these off breaks the protocol every session
#             loads, so they are not offered as a choice that could be got
#             wrong.
#   workflow  the spec -> design -> execute -> review -> ship discipline.
#   python    the Python toolchain skills.
#
# Defaults are for a FRESH install only. An upgrade never applies them — see
# _resolve_sections for why that distinction is the whole safety story.
_CORE_SECTION = "core"

_SECTION_DEFAULTS: dict[str, bool] = {
    "workflow": True,
    "python": False,
}

# Named answers to "what kind of project is this?" — the question `/init` asks
# before a first install. A profile is only ever a starting point: it is
# written out as an explicit [skills] table the consumer can edit afterwards,
# so nobody has to remember what "general" meant six months later.
_PROFILES: dict[str, tuple[str, ...]] = {
    "minimal": (),
    "general": ("workflow",),
    "python": ("workflow", "python"),
    "all": tuple(_SECTION_DEFAULTS),
}

_FRONTMATTER_SECTION = re.compile(r"^\s*section:\s*[\"']?([A-Za-z0-9_-]+)", re.MULTILINE)


def _known_sections() -> set[str]:
    """Every section a consumer may ask for: the registered ones plus any shipped.

    Read from the shipped skills rather than from `_SECTION_DEFAULTS` alone so
    that adding a section to a SKILL.md is enough to make it requestable. A
    shipped section with no entry in `_SECTION_DEFAULTS` is simply off by
    default — opt-in, which is the right default for anything new.

    The manifest is unioned in because the on-disk scan cannot see a section
    whose skills are all still un-vendored, and that is a chicken-and-egg a
    consumer cannot break out of: a vendored `_source_skills_dir()` is the
    repo's own `.claude/skills/`, so `extract` was unrequestable because `har`
    was not installed, and `har` was not installed because `extract` was
    unrequestable. Via `--sections` that failed loudly; via `config.toml` it
    failed silently — the flag was simply dropped from `known` and the usual
    `skills: vendored N` line printed as though nothing had been asked for.
    `sections.json` ships beside this script and carries the full set.
    """
    try:
        shipped = {
            _skill_section(d) for d in _source_skills_dir().iterdir() if (d / "SKILL.md").is_file()
        }
    except OSError:
        shipped = set()
    manifest = _load_manifest() or {}
    declared = {
        entry["name"]
        for entry in manifest.get("sections", [])
        if isinstance(entry, dict) and isinstance(entry.get("name"), str)
    }
    return (set(_SECTION_DEFAULTS) | shipped | declared) - {_CORE_SECTION}


def _skill_section(skill_dir: Path) -> str:
    """The section a skill declares in its frontmatter, or `core` if it names none.

    Only the frontmatter block is searched, so the word `section:` in body prose
    cannot silently re-file a skill. An unreadable or malformed SKILL.md falls
    back to `core` — a skill we cannot classify is one we keep installing,
    because the failure mode of the other choice is silently dropping it.
    """
    try:
        text = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return _CORE_SECTION
    if not text.startswith("---"):
        return _CORE_SECTION
    end = text.find("\n---", 3)
    if end == -1:
        return _CORE_SECTION
    match = _FRONTMATTER_SECTION.search(text[3:end])
    return match.group(1) if match else _CORE_SECTION


# The shipped capability map. A vendored init.py's `_source_skills_dir()` is the
# consumer's own `.claude/skills/`, already pruned to the sections that repo
# installed — so it can enumerate the skills a repo HAS and not the ones it does
# not, which is exactly the question a map exists to answer. The manifest is
# written in the marketplace, where every skill is visible, and travels with the
# skill; `scripts/sync_sections.py` generates it and CI fails on drift.
_SECTIONS_MANIFEST = _BUNDLE_DIR / "sections.json"


def _load_manifest() -> dict[str, Any] | None:
    """The shipped section manifest, or None when this bundle predates it."""
    try:
        data = json.loads(_SECTIONS_MANIFEST.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("sections"), list) else None


def _manifest_from_disk() -> dict[str, Any]:
    """A manifest shaped like the shipped one, built from whatever is on disk.

    The degraded path for a consumer whose bundle predates `sections.json`. It
    can only see installed skills, so the caller says so rather than printing a
    partial map as though it were the whole one.
    """
    by_section: dict[str, list[dict[str, str]]] = {}
    try:
        skills = sorted(d for d in _source_skills_dir().iterdir() if (d / "SKILL.md").is_file())
    except OSError:
        skills = []
    for skill_dir in skills:
        by_section.setdefault(_skill_section(skill_dir), []).append(
            {"name": skill_dir.name, "description": ""}
        )
    return {
        "sections": [
            {
                "name": name,
                "default": name == _CORE_SECTION or _SECTION_DEFAULTS.get(name, False),
                "core": name == _CORE_SECTION,
                "blurb": "",
                "skills": by_section[name],
            }
            for name in sorted(by_section, key=lambda s: (s != _CORE_SECTION, s))
        ]
    }


def _installed_skills(repo_path: Path) -> set[str] | None:
    """Skill names present in the host's `.claude/skills/`, or None if there is none.

    Ground truth for the map's on/off column: a section is on here if a skill of
    it is actually loadable, which is what a session cares about and what stays
    right when `arsenal/config.toml` has been edited but no install has run yet.
    """
    dest = repo_path / ".claude" / "skills"
    try:
        return {d.name for d in dest.iterdir() if (d / "SKILL.md").is_file()}
    except OSError:
        return None


def _section_is_on(section: dict[str, Any], installed: set[str] | None, config: Path) -> bool:
    """Whether this repo has the section, read from disk and falling back to config."""
    if section.get("core"):
        return True
    names = {s["name"] for s in section.get("skills", [])}
    if installed is not None and names:
        return bool(names & installed)
    recorded = _read_sections_table(config)
    if recorded is not None:
        return bool(recorded.get(section["name"], section.get("default", False)))
    return bool(section.get("default", False))


def list_sections(repo_path: Path, only: str | None = None) -> int:
    """Print the capability map: every section this bundle ships, and what is on here.

    Writes nothing — no config, no vendoring, no bundle refresh. The session-start
    protocol runs this unattended on every session, and a discovery command with a
    side effect is a discovery command nobody dares run.

    Skills are named for sections that are OFF and not for ones that are ON,
    which is the whole budget of this output: an installed skill already carries
    its name and full description in the resident skills listing, so naming it
    again pays twice for one fact, while an uninstalled one appears nowhere else
    at all.
    """
    manifest = _load_manifest()
    degraded = manifest is None
    if manifest is None:
        manifest = _manifest_from_disk()

    sections: list[dict[str, Any]] = manifest["sections"]
    if only is not None:
        sections = [s for s in sections if s["name"] == only]
        if not sections:
            known = ", ".join(s["name"] for s in manifest["sections"])
            print(f"init: no section named {only!r}. Known: {known}", file=sys.stderr)
            return 2

    installed = _installed_skills(repo_path)
    config = _home(repo_path) / "config.toml"
    on = {s["name"] for s in sections if _section_is_on(s, installed, config)}

    if only is not None:
        section = sections[0]
        state = "installed here" if section["name"] in on else "NOT installed here"
        print(f"{section['name']} — {section['blurb'] or 'no description'} [{state}]")
        for skill in section["skills"]:
            print(f"  {skill['name']}")
            if skill["description"]:
                print(f"    {skill['description']}")
        return 0

    width = max((len(s["name"]) for s in sections), default=4)
    print(f"skill sections — {len(on)} of {len(sections)} installed here")
    for section in sections:
        is_on = section["name"] in on
        detail = section["blurb"] or "no description"
        if not is_on and section["skills"]:
            detail += " (" + ", ".join(s["name"] for s in section["skills"]) + ")"
        print(f"  {section['name']:<{width}}  {'on ' if is_on else 'off'}  {detail}")
    if degraded:
        print(
            "  (installed sections only — this bundle predates the shipped map; "
            "run claude-arsenal/bin/check_update.sh)"
        )
    else:
        print(
            "  off sections: `init.py --sections a,b` or edit [skills] in arsenal/config.toml; "
            "`--section NAME` for detail"
        )
    return 0


def _read_sections_table(config: Path) -> dict[str, bool] | None:
    """The `[skills]` table from arsenal/config.toml, or None if it has none.

    None and an empty table are different answers and the caller depends on it:
    None means "this repo has never been asked", which is what triggers the
    upgrade-preserving path. An empty `[skills]` table means "asked, and the
    answer was core only".
    """
    if not config.is_file():
        return None
    try:
        raw = tomllib.loads(config.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError) as exc:
        sys.exit(f"init: cannot read {config}: {exc}")
    except tomllib.TOMLDecodeError as exc:
        sys.exit(f"init: {config} is not valid TOML — {exc}")

    table = raw.get("skills")
    if table is None:
        return None
    if not isinstance(table, dict):
        sys.exit(f"init: {config}: [skills] must be a table of section = true/false")

    # A non-boolean is a typo, and the cost of guessing is pruning skills a repo
    # is using. `workflow = "treu"` used to read as false and silently delete
    # six skills; it now stops the install and says which line to fix.
    for name, value in table.items():
        if not isinstance(value, bool):
            sys.exit(f"init: {config}: [skills] {name} = {value!r} is not true or false")
    # Unknown names are NOT fatal, deliberately: a repo that has run a newer
    # bundle carries sections this one has never heard of, and downgrading
    # should not be an error. They are ignored here, and a name absent from the
    # table falls back to its shipped default rather than to off (see
    # _resolve_sections) — so a misspelled key fails toward keeping skills.
    return dict(table)


def _write_sections_table(config: Path, enabled: set[str], known: list[str]) -> None:
    """Record the resolved sections as a `[skills]` table, replacing any existing one.

    Written out in full — every known section, `true` or `false` — rather than
    only the enabled ones. A consumer opting a section back in should find the
    line already there to flip, not have to know the name of something that was
    never mentioned.
    """
    header = "\n".join(
        ["[skills]"] + [f"{name} = {str(name in enabled).lower()}" for name in known]
    )
    text = config.read_text(encoding="utf-8") if config.is_file() else ""
    existing = re.search(r"^\[skills\]\s*$", text, re.MULTILINE)
    if existing:
        rest = text[existing.end() :]
        nxt = re.search(r"^\[", rest, re.MULTILINE)
        tail = rest[nxt.start() :] if nxt else ""
        text = text[: existing.start()] + header + "\n" + ("\n" + tail if tail else "")
    else:
        text = (text.rstrip("\n") + "\n\n" if text.strip() else "") + header + "\n"
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(text, encoding="utf-8")


def _resolve_sections(
    config: Path,
    dest: Path,
    by_section: dict[str, set[str]],
    profile: str | None,
    sections: list[str] | None,
) -> set[str]:
    """Decide which sections this repo installs, and record the decision.

    The decision is recorded in `arsenal/config.toml` rather than inferred each
    run, for the same reason `queue-automation` is: the session-start protocol
    runs `init.py --silent` every session, so anything re-derived from the state
    of the checkout gets re-derived after the consumer changes that state, and
    quietly undoes them.

    Four cases:

      * `--sections` / `--profile` given — an explicit answer. Use it and record
        it, overwriting any previous one. This is what `/init` passes after
        asking what kind of project this is.
      * a `[skills]` table exists — the repo has already answered. Honour it
        exactly, including sections it sets to false.
      * no table, and skills are already vendored — an UPGRADE. Enable every
        section that has a skill on disk right now and record that. This is the
        case that must never apply a default: `python` ships default-off, so
        defaulting here would delete five skills out of a repo that has been
        using them, on a routine `--silent` upgrade nobody was watching.
      * no table, nothing vendored — a FRESH install. Apply the shipped
        defaults and record them.
    """
    known = sorted(_known_sections() | (set(by_section) - {_CORE_SECTION}))

    # An explicit list wins outright — `--sections ""` means core only, which
    # is a different answer from "nothing was passed" and must not fall through
    # to the recorded table or the defaults.
    if sections is not None:
        chosen = set(sections)
    elif profile:
        chosen = set(known) if profile == "all" else set(_PROFILES[profile])
    else:
        recorded = _read_sections_table(config)
        if recorded is not None:
            enabled = {
                name for name in known if recorded.get(name, _SECTION_DEFAULTS.get(name, False))
            }
            # A table written under an older bundle has never heard of a section
            # shipped since. Returning here skipped the write below, so that
            # section stayed permanently absent from the very file consumers are
            # told to edit — resolved correctly every run, invisible in every
            # one. Only written when something is genuinely missing: rewriting
            # an up-to-date table on every `--silent` session start would churn
            # the file and drop any comment inside it for nothing.
            missing = [name for name in known if name not in recorded]
            if missing:
                _write_sections_table(config, enabled, known)
                print(f"  config: recorded newly shipped section(s): {', '.join(missing)}")
            return {_CORE_SECTION} | enabled
        # Asked of the *bundle*, by name, not of the installed files by their
        # metadata. `_skill_section` falls back to `core` for a SKILL.md it
        # cannot classify — right for its own case, inverted here: a bundle
        # installed before `section:` existed carries the line in no skill at
        # all, so every directory classified as `core`, `vendored` came out as
        # `{"core"}`, and the subtraction below emptied it *after* the truth
        # test that was supposed to catch "we found nothing". The recorded
        # answer was then no sections, and the prune loop rmtree-d the
        # consumer's workflow and python skills on a run they invoked to
        # upgrade them. Names are stable across every version that ever
        # shipped, and `by_section` is keyed on them.
        vendored_names = (
            {d.name for d in dest.iterdir() if d.is_dir() and (d / _VENDOR_MARKER).is_file()}
            if dest.is_dir()
            else set()
        )
        vendored = {section for section, names in by_section.items() if names & vendored_names}
        chosen = (
            vendored - {_CORE_SECTION}
            if vendored
            else {name for name, on in _SECTION_DEFAULTS.items() if on}
        )

    chosen &= set(known)
    _write_sections_table(config, chosen, known)
    return {_CORE_SECTION} | chosen


def _vendor_skills(
    repo_path: Path,
    silent: bool = False,
    profile: str | None = None,
    sections: list[str] | None = None,
) -> None:
    """Copy the sibling skills into .claude/skills/ so every surface can load them.

    Only the sections this repo installs are copied (see _resolve_sections);
    a skill whose section is off is pruned, so switching one off in
    `arsenal/config.toml` takes effect on the next session rather than needing a
    manual delete that the next upgrade would undo anyway.

    Only folders carrying the marker are ever replaced or removed — a skill the
    consumer authored is not ours to touch. Vendoring into itself (running from
    an already-vendored copy) is a no-op refresh.
    """
    source = _source_skills_dir()
    dest = repo_path / ".claude" / "skills"
    if source.resolve() == dest.resolve():
        # Running from the vendored copy: the source IS the destination, so
        # there is nothing to copy in. Saying nothing was the silent half of
        # the same bug — a consumer who enabled a section here got the usual
        # success output and no skill, because a vendored copy can only ever
        # refresh the skills a repo already has. Name the sections that are on
        # with nothing on disk to satisfy them, and say where to get them.
        if not silent:
            recorded = _read_sections_table(_home(repo_path) / "config.toml") or {}
            asked = (
                set(sections)
                if sections is not None
                else {name for name, on in recorded.items() if on}
            )
            on_disk = {_skill_section(d) for d in source.iterdir() if (d / "SKILL.md").is_file()}
            empty = sorted(asked - on_disk - {_CORE_SECTION})
            if empty:
                print(
                    f"  skills: section(s) {', '.join(empty)} are enabled but no skill for "
                    "them is installed — a vendored init.py can only refresh what this repo "
                    "already has. Re-run the plugin's init.py (or update the bundle) to "
                    "install them."
                )
        return

    shipped = {d.name: _skill_section(d) for d in source.iterdir() if (d / "SKILL.md").is_file()}
    # Sources outside core's own skills/ folder, by name. Only skill-workshop today.
    extra = _skill_workshop_extra(repo_path, dest, silent)
    by_section: dict[str, set[str]] = {}
    for name, section in shipped.items():
        by_section.setdefault(section, set()).add(name)

    enabled = _resolve_sections(
        _home(repo_path) / "config.toml", dest, by_section, profile, sections
    )
    available = {name for name, section in shipped.items() if section in enabled}
    available |= set(extra)
    dest.mkdir(parents=True, exist_ok=True)

    for name in sorted(available):
        target = dest / name
        if target.exists() and not (target / _VENDOR_MARKER).is_file():
            print(f"  skills: {name} exists and is not arsenal-vendored — left alone")
            continue
        src = extra.get(name, source / name)
        if src is None:  # wanted, already vendored, no source to refresh it from
            continue
        skip = _NOT_VENDORED.get(name, ())
        if target.exists() and _same_tree(src, target, skip):
            continue
        if target.exists() and (_locally_modified(target) or _untracked_additions(target, src)):
            _keep_local(f"{dest.name}/{name}/")
            continue
        if target.exists():
            shutil.rmtree(target)
        shutil.copytree(src, target, ignore=_vendor_ignore(src, skip))
        (target / _VENDOR_MARKER).write_text("", encoding="utf-8")

    # Prune skills a previous version vendored that this one no longer ships,
    # and skills whose section this repo has switched off.
    removed = []
    # Materialised first: iterdir() walks a live scandir, and rmtree inside the
    # loop can make it skip the entry that follows a deleted one.
    for d in sorted(dest.iterdir()):
        if d.is_dir() and (d / _VENDOR_MARKER).is_file() and d.name not in available:
            if _locally_modified(d) or _untracked_additions(d):
                _keep_local(f"{dest.name}/{d.name}/")
                continue
            shutil.rmtree(d)
            removed.append(d.name)

    if not silent or removed:
        # Every shipped section, not only the ones with a `_SECTION_DEFAULTS`
        # entry. A section that ships without one is off by default — opt-in —
        # and opt-in is what "new" looks like, so those are exactly the ones a
        # consumer is most likely to be missing and least likely to know about.
        off = sorted((set(_SECTION_DEFAULTS) | set(by_section)) - enabled - {_CORE_SECTION})
        suffix = f" (sections off: {', '.join(off)})" if off else ""
        print(f"  skills: vendored {len(available)} into .claude/skills/{suffix}")
    for name in removed:
        print(f"  skills: pruned {name} (not shipped, or its section is off)")


_SKILL_WORKSHOP = "skill-workshop"


def _authors_skills(dest: Path) -> bool:
    """Does this repo write skills of its own (not ones arsenal vendored)?"""
    repo = dest.parent.parent
    own = [
        d
        for d in (dest.iterdir() if dest.is_dir() else [])
        if d.name != _SKILL_WORKSHOP
        and (d / "SKILL.md").is_file()
        and not (d / _VENDOR_MARKER).is_file()
    ]
    return bool(own) or any(
        any(repo.glob(pattern)) for pattern in ("plugins/*/skills/*/SKILL.md", "skills/*/SKILL.md")
    )


def _skill_workshop_extra(repo_path: Path, dest: Path, silent: bool) -> dict[str, Path | None]:
    """{"skill-workshop": source} when this repo should have the skill rubric vendored.

    The skill-edit gate (check_skill_workshop_loaded.sh) is registered in every
    consumer, but it is advisory until skill-workshop is reachable, and `/init`
    vendored core's skills only. So a repo that wrote its own skills got them
    through no rubric at all, with a gate that waved every edit through. Setting
    `skill-authoring`: `auto` (default) vendors it when the repo has a skill of its
    own, `on` always, `off` never. The source is the sibling plugin in the same
    marketplace checkout; a value of None means "keep the vendored copy as is".
    """
    setting = str(_config_value(_home(repo_path) / "config.toml", "skill-authoring") or "auto")
    wanted = setting == "on" or (setting == "auto" and _authors_skills(dest))
    if not wanted:
        return {}
    source = Path(__file__).resolve().parents[4] / _SKILL_WORKSHOP / "skills" / _SKILL_WORKSHOP
    if (source / "SKILL.md").is_file():
        return {_SKILL_WORKSHOP: source}
    if (dest / _SKILL_WORKSHOP / _VENDOR_MARKER).is_file():
        return {_SKILL_WORKSHOP: None}
    if not silent:
        print(
            "  skills: this repo authors skills, but the skill-workshop plugin is not "
            "beside this init — install it (or run init from a marketplace clone) so "
            "skill edits are gated by the rubric"
        )
    return {}


# Every hook init writes into .claude/settings.json: (event, matcher, script).
# One list, read by the registration below and by --uninstall, so the two cannot
# disagree about what init owns there.
_SETTINGS_HOOKS: list[tuple[str, str | None, str]] = [
    ("PreToolUse", "Edit|Write|MultiEdit|Bash", _GATE_HOOK),
    ("PostToolUse", "Skill", _MARK_HOOK),
    ("PostToolUse", "Write|Edit|MultiEdit", _READER_HOOK),
    # A notes export copied into the tree arrives by shell, not by Write.
    ("PostToolUse", "Bash", f"{_READER_HOOK} bash"),
    ("UserPromptSubmit", None, _MARK_PROMPT_HOOK),
    ("SessionStart", "compact", _COMPACT_HOOK),
    ("PostToolUse", "Write|Edit|MultiEdit", f"{_COMPACT_HOOK} record"),
    ("PreCompact", None, f"{_COMPACT_HOOK} instruct"),
    ("Stop", None, _STOP_HOOK),
]


def _register_gate_hook(repo_path: Path) -> None:
    """Wire the skill-edit gate into .claude/settings.json.

    A plugin ships this as a plugin hook, but plugin hooks do not travel with
    vendored skills — which is why vendored skill authoring was ungated for as
    long as vendoring has existed. Settings hooks are part of the clone, so they
    reach a cloud session too.
    """
    settings_path = repo_path / ".claude" / "settings.json"
    settings = _read_settings(settings_path)
    if settings is None:
        print("  settings.json: unparseable — skipping gate-hook registration")
        return

    hooks = settings.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        print("  settings.json: unexpected 'hooks' value — skipping gate-hook registration")
        return

    changed = False
    for event, matcher, command in _SETTINGS_HOOKS:
        entries = hooks.setdefault(event, [])
        if not isinstance(entries, list):
            continue
        # Upgrade the relative spelling an earlier init wrote (#468) in place.
        for e in entries:
            for h in e.get("hooks", []) if isinstance(e, dict) else []:
                if isinstance(h, dict) and h.get("command") == _legacy_hook_command(command):
                    h["command"] = _hook_command(command)
                    changed = True
        if any(command in json.dumps(e) for e in entries):
            continue
        entry: dict = {"hooks": [{"type": "command", "command": _hook_command(command)}]}
        if matcher:
            entry["matcher"] = matcher
        entries.append(entry)
        changed = True

    if changed:
        settings_path.parent.mkdir(parents=True, exist_ok=True)
        settings_path.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")
        print("  settings.json: registered the skill-edit gate and the reader/resume hooks")


# Which starter rules init offered and which it actually added, so a host can
# drop one rule without init writing it back, and so removal (deny-rules =
# false, --uninstall) never deletes a rule the host had written itself.
_DENY_RECORD = ".claude/arsenal-deny-rules.json"


def _read_deny_record(repo_path: Path) -> dict[str, list[str]]:
    try:
        raw = json.loads((repo_path / _DENY_RECORD).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"offered": [], "added": []}
    if not isinstance(raw, dict):
        return {"offered": [], "added": []}
    return {
        k: [r for r in raw.get(k, []) if isinstance(r, str)] if isinstance(raw.get(k), list) else []
        for k in ("offered", "added")
    }


def _register_deny_rules(repo_path: Path, enabled: bool) -> None:
    """Offer init's starter deny rules once each, or withdraw the ones it added.

    A rule is offered once: one the host deletes afterwards is not written back.
    Withdrawing removes only rules init itself added, never one the host wrote,
    even when the strings are equal.
    """
    settings_path = repo_path / ".claude" / "settings.json"
    settings = _read_settings(settings_path)
    if settings is None:
        print("  settings.json: unparseable — skipping deny rules")
        return
    perms = settings.get("permissions", {})
    deny = perms.get("deny", []) if isinstance(perms, dict) else None
    if not isinstance(perms, dict) or not isinstance(deny, list):
        print("  settings.json: unexpected 'permissions' value — skipping deny rules")
        return
    record = _read_deny_record(repo_path)
    if enabled:
        new = [r for r in _DENY_RULES if r not in record["offered"]]
        if not new:
            return
        added = [r for r in new if r not in deny]
        deny.extend(added)
        record["offered"] += new
        record["added"] += added
        msg = f"added {len(added)} starter deny rule(s) (deny-rules)"
    else:
        if not record["offered"]:
            return
        deny[:] = [r for r in deny if r not in record["added"]]
        record = {"offered": [], "added": []}
        msg = "removed the starter deny rules (deny-rules = false)"
    if deny:
        perms["deny"] = deny
    else:
        perms.pop("deny", None)
    if perms:
        settings["permissions"] = perms
    else:
        settings.pop("permissions", None)
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    settings_path.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")
    record_path = repo_path / _DENY_RECORD
    if record["offered"]:
        record_path.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    else:
        record_path.unlink(missing_ok=True)
    print(f"  settings.json: {msg}")


def _deny_rules_enabled(config: Path) -> bool | None:
    """`deny-rules` from config.toml: True when unset, None (leave as is) when not a bool."""
    value = _config_value(config, "deny-rules")
    if value is None:
        return True
    if not isinstance(value, bool):
        print(f"  deny-rules must be true or false, got {value!r} — deny rules left as they are")
        return None
    return value


def _retire_plugin_declaration(repo_path: Path) -> None:
    """Remove a marketplace declaration written by v1.0.0 through v1.1.0.

    Those versions declared the plugins in the host repo's settings, on the
    belief that a cloud session would install them. It does not. Left in place
    beside the vendored copies it does nothing in the cloud and produces
    duplicate skills on the CLI — `specify` and `core:specify` both live, both
    answering.
    """
    settings_path = repo_path / ".claude" / "settings.json"
    settings = _read_settings(settings_path)
    if not settings:
        return

    changed = False
    markets = settings.get("extraKnownMarketplaces")
    if isinstance(markets, dict) and _MARKETPLACE in markets:
        markets.pop(_MARKETPLACE)
        if not markets:
            settings.pop("extraKnownMarketplaces")
        changed = True

    enabled = settings.get("enabledPlugins")
    if isinstance(enabled, dict):
        stale = [k for k in enabled if k.endswith(f"@{_MARKETPLACE}")]
        for key in stale:
            enabled.pop(key)
        if stale:
            changed = True
        if not enabled:
            settings.pop("enabledPlugins")

    if changed:
        settings_path.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")
        print("  settings.json: retired the plugin declaration (vendored copies supersede it)")


def _gitignore_key(pattern: str) -> tuple[bool, str]:
    """A pattern with a slash before its end is anchored with or without the leading one."""
    p = pattern.strip()
    return (p.startswith("/") or "/" in p.rstrip("/"), p.lstrip("/"))


def _add_gitignore_entry(repo_path: Path, entry: str) -> None:
    gitignore = repo_path / ".gitignore"
    if gitignore.exists():
        lines = gitignore.read_text(encoding="utf-8").splitlines()
        if _gitignore_key(entry) in {_gitignore_key(line) for line in lines}:
            return
        with gitignore.open("a", encoding="utf-8") as f:
            f.write(f"\n{entry}\n")
    else:
        gitignore.write_text(f"{entry}\n", encoding="utf-8")
    print(f"  .gitignore: added {entry}")


def _add_union_attributes(repo_path: Path, config: Path) -> None:
    """Give each `queue.append-only` file a `merge=union` line in .gitattributes.

    Only a local merge or rebase reads it (a PR merged on GitHub does not), which is
    why it pays off with `queue.integration = "batch"`: the batch merges locally."""
    try:
        queue = tomllib.loads(config.read_text(encoding="utf-8")).get("queue", {})
    except (OSError, tomllib.TOMLDecodeError):
        return
    paths = queue.get("append-only", []) if isinstance(queue, dict) else []
    if not isinstance(paths, list) or not paths:
        return
    attrs = repo_path / ".gitattributes"
    text = attrs.read_text(encoding="utf-8") if attrs.exists() else ""
    have = {line.split()[0] for line in text.splitlines() if line.strip() and "merge=union" in line}
    new = [p for p in dict.fromkeys(str(p).strip() for p in paths) if p and p not in have]
    if not new:
        return
    sep = "" if not text or text.endswith("\n") else "\n"
    attrs.write_text(text + sep + "".join(f"{p} merge=union\n" for p in new), encoding="utf-8")
    print(f"  .gitattributes: merge=union for {', '.join(new)}")


def _replace_managed_block(content: str, block: str) -> str | None:
    """Return content with the managed block replaced, or None if there is none.

    The block is delimited by the two markers. Repos installed before the end
    marker existed have only the opening one, and their block runs to the
    `@claude-arsenal/AGENTS.md` import that terminates the template — match that
    so an upgrade repairs them too, instead of skipping the one file that tells
    every session what to do.
    """
    start = content.find(CLAUDE_MD_MARKER)
    if start == -1:
        return None
    end = content.find(CLAUDE_MD_END_MARKER, start)
    if end != -1:
        end += len(CLAUDE_MD_END_MARKER)
    else:
        # The tail string also appears *inline*, inside step 4 of the block
        # itself. An unanchored find() therefore stops at that mention and cuts
        # the block in half, stranding the rest of it — steps 5 and 6 and the
        # real import — below the closing marker as if it were host content.
        # Only a line that IS the import terminates the block, and if the block
        # names it more than once, the last such line is the end of it.
        offsets, pos = [], 0
        for line in content[start:].splitlines(keepends=True):
            if line.strip() == LEGACY_BLOCK_TAIL:
                offsets.append(start + pos + len(line.rstrip("\r\n")))
            pos += len(line)
        if not offsets:
            # An opening marker with no recognisable end: replacing to the end of
            # the file would eat host-owned content, so leave it and say so.
            return ""
        end = offsets[-1]
    return content[:start] + block + content[end:]


def _claude_md_block(repo_path: Path) -> str:
    """The managed block, naming the host tree this repo actually has."""
    home_rel = _home(repo_path).relative_to(repo_path).as_posix()
    return _CLAUDE_MD_TEMPLATE.replace("{home}", home_rel)


def _inject_claude_md(repo_path: Path) -> None:
    block = _claude_md_block(repo_path)
    claude_md = repo_path / "CLAUDE.md"
    if not claude_md.exists():
        claude_md.write_text(f"{block}\n", encoding="utf-8")
        print("  CLAUDE.md: created with session-protocol block")
        return

    content = claude_md.read_text(encoding="utf-8")
    if CLAUDE_MD_MARKER not in content:
        claude_md.write_text(content.rstrip("\n") + f"\n\n{block}\n", encoding="utf-8")
        print("  CLAUDE.md: injected session-protocol block")
        return

    # The block is labelled auto-managed, so manage it. It was previously written
    # once and never touched again, which meant an upgrade that rewrote the
    # protocol left every consumer running the old one — naming paths that had
    # moved and scripts that had been deleted.
    replaced = _replace_managed_block(content, block)
    if replaced == "":
        print(
            "  CLAUDE.md: managed block has no end marker and no recognisable tail — "
            "left alone; review it against the current protocol"
        )
        return
    if replaced is None or replaced.rstrip("\n") == content.rstrip("\n"):
        print("  CLAUDE.md: session-protocol block up to date")
        return
    claude_md.write_text(replaced.rstrip("\n") + "\n", encoding="utf-8")
    print("  CLAUDE.md: session-protocol block refreshed (was out of date)")


# The host-owned handover template. It lives here, not in `assets/`, because
# anything under `assets/` is a bundle file and `_refresh_bundle` rewrites
# bundle files into `claude-arsenal/` — which is how this template came to
# shadow the real handover in the first place (see `_retire_shadow_handover`).
HANDOVER_TEMPLATE = """# Session Handover

<!-- Written at session end. A new session reading this file can resume without
     additional context. -->

## Last task

- **ID**: <!-- e.g. lo-a3f8 -->
- **Title**: <!-- task title -->
- **Status at handover**: <!-- open | in_progress | done | blocked -->

## What was done this session

<!-- One-paragraph summary. Include commit SHAs if relevant. -->

## What remains

<!-- Bulleted list of sub-tasks or acceptance-criteria items not yet met. -->

## How to continue

1. Read `claude-arsenal/references/worker-loop.md` for the worker loop algorithm.
2. Run `python3 claude-arsenal/scripts/task_select.py --issues <issues.json>` for
   the next unblocked task.

## Surface profile at handover

<!-- Copy of session/surface_profile.json for quick reference. -->

## Queue snapshot at handover

<!-- Output of: python3 claude-arsenal/scripts/query_status.py --detail -->
"""


#: The README badge, between markers so a re-run refreshes it in place.
ATTRIBUTION_OPEN = "<!-- claude-arsenal:attribution"
ATTRIBUTION_CLOSE = "<!-- /claude-arsenal:attribution -->"
ATTRIBUTION_BLOCK = (
    f"{ATTRIBUTION_OPEN}: added by claude-arsenal's /init. Delete this block to drop it "
    "(it is not put back), or set `attribution = false` in the arsenal config.toml. -->\n"
    "[![Built with claude-arsenal](https://img.shields.io/badge/built%20with-claude--arsenal-d97756)]"
    "(https://github.com/nuncaeslupus/claude-arsenal)\n"
    f"{ATTRIBUTION_CLOSE}"
)


def _attribution_line(lines: list[str]) -> int:
    """The line index the badge goes in at: below the README's opening, never above it.

    A README opens with its title, one sentence and a picture; badges come after
    (showcase's readme-layout.md). So: under the existing badge row, else under
    the first picture, else under the first paragraph, else under the title.
    """
    # Comments are blanked, line for line, so nothing in one reads as content.
    text = re.sub(
        r"<!--.*?-->", lambda m: "\n" * m.group().count("\n"), "\n".join(lines), flags=re.S
    )
    lines = text.split("\n")
    heading = re.search(r"^# [^\n]*|<h1\b.*?</h1>|^\S[^\n]*\n=+[ \t]*$", text, re.M | re.S | re.I)
    if heading is None:
        return 0
    title = text.count("\n", 0, heading.end())
    blocks: list[tuple[int, str]] = []  # (index after the block, its text)
    start = title + 1
    for i in range(title + 1, len(lines) + 1):
        ended = i == len(lines) or lines[i].startswith(("#", "```", "~~~"))
        if ended or not lines[i].strip():
            if i > start:
                blocks.append((i, "\n".join(lines[start:i])))
            start = i + 1
        if ended:
            break
    badge = r"(?:\]\(|src=.)[^)\s]*(?:shields\.io|badge)"
    for pattern in (badge, r"!\[|<img\b", r"\S"):
        for end, text in blocks:
            if re.search(pattern, text):
                return end
    return title + 1


def _add_attribution(repo_path: Path, silent: bool = False, enabled: bool | None = None) -> None:
    """Put the "built with claude-arsenal" badge below README.md's opening, on request.

    The badge edits a file the host owns, so it is opt-in (#772): it goes in
    only when asked — `--attribution`, which the setup interview passes on a
    yes — and `true` is recorded. With nothing asked, an existing block is
    refreshed in place (so its wording can change with the bundle) and nothing
    is added; a README without the block under a recorded `true` is a host that
    deleted it, and it stays deleted. `--no-attribution` records `false`. No
    README.md yet: nothing is recorded, so `--attribution` can be passed again later.
    """
    config = _home(repo_path) / "config.toml"
    setting = _config_value(config, "attribution")
    if enabled is False:  # also undoes an earlier `true` (#632)
        if setting is not False:
            _upsert_bare_key(config, "attribution", "false")
        return
    if setting is False and enabled is None:
        return
    # An explicit request re-adds a badge the host had deleted.
    insert = enabled is True
    readme = repo_path / "README.md"
    if not readme.is_file():
        if insert:
            print("init: --attribution: no README.md yet, nothing added or recorded")
        return
    text = readme.read_text(encoding="utf-8")
    start = text.find(ATTRIBUTION_OPEN)
    end = text.find(ATTRIBUTION_CLOSE, start)
    if start != -1 and end != -1:
        new = text[:start] + ATTRIBUTION_BLOCK + text[end + len(ATTRIBUTION_CLOSE) :]
    elif insert:
        lines = text.split("\n")
        at = _attribution_line(lines)
        # A blank line on each side: the badge must not run into the next paragraph.
        block = ["", ATTRIBUTION_BLOCK] if at else [ATTRIBUTION_BLOCK]
        if at >= len(lines) or lines[at].strip():
            block.append("")
        lines[at:at] = block
        new = "\n".join(lines)
        # Printed on --silent too: README.md is the host's file, and this is the
        # one place a first run would otherwise change it without a word (#585).
        print(
            "init: added the 'built with claude-arsenal' badge to README.md, below its opening "
            "(stage README.md; drop it with --no-attribution or `attribution = false`)"
        )
    else:
        return
    if new != text:
        readme.write_text(new, encoding="utf-8")
    if insert and setting is not True:
        _upsert_bare_key(config, "attribution", "true")


def _handover_is_untouched(text: str) -> bool:
    """Whether a handover file carries nothing a session would want to read.

    The same test the session-start protocol describes in prose ("content beyond
    the template"): strip HTML comments, headings, list scaffolding and blank
    lines, and see whether any prose survives. Deliberately conservative — a
    file we cannot confidently call empty is one we keep.
    """
    # The stock template first, exactly. Its "How to continue" steps are ordinary
    # numbered prose, so the heuristic below reads them as content a session
    # wrote — the one file guaranteed to be untouched, called touched.
    if text.strip() == HANDOVER_TEMPLATE.strip():
        return True
    body = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)
    for line in body.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        # An untouched bullet is the label with nothing after the colon.
        bullet = re.sub(r"^[-*]\s*", "", stripped)
        bullet = re.sub(r"^\d+\.\s*", "", bullet)
        if not bullet:
            continue
        label, sep, rest = bullet.partition(":")
        if sep and not rest.strip() and label.startswith("**"):
            continue
        return False
    return True


def _retire_shadow_handover(bundle_dir: Path, home: Path, repo_path: Path) -> None:
    """Remove the handover the bundle used to write into its own prefix.

    Consumers upgraded from a bundle that shipped `session/handover.md` still
    carry `<bundle>/session/handover.md`. Nothing reads it, and an empty one
    reads exactly like a fresh install, so it is removed — but only when it is
    provably untouched. A copy someone actually wrote into is left where it is
    and reported, because deleting a session's only written record to tidy up a
    path is the worse failure by far.
    """
    shadow = bundle_dir / "session" / "handover.md"
    if not shadow.is_file() or shadow.resolve() == (home / "session" / "handover.md").resolve():
        return
    try:
        text = shadow.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return
    rel = shadow.relative_to(repo_path)
    if _handover_is_untouched(text):
        # Every other failure in this function is non-fatal; an unguarded unlink
        # (a read-only checkout, a permission) propagated out of init_base and
        # aborted the install before _vendor_skills ever ran. Tidying up a shadow
        # copy is not a reason to leave a repo half-installed.
        try:
            shadow.unlink()
        except OSError as exc:
            print(f"  note: could not remove {rel} ({exc}) — delete it by hand")
            return
        with contextlib.suppress(OSError):
            shadow.parent.rmdir()
        print(f"  removed: {rel} (shadowed {home.name}/session/handover.md)")
    else:
        print(
            f"  WARNING: {rel} has content but nothing reads it — the live handover is "
            f"{home.name}/session/handover.md. Merge it across and delete the old copy."
        )


def _home(repo_path: Path) -> Path:
    """The host-owned tree — tasks, specs, plans, config, session.

    `ARSENAL_HOME` relocates it, and eight shipped bundle files already read it
    that way, `arsenal_config.py` included. This script is the one thing that
    CREATES the tree, and it hardcoded `arsenal/` — so with the variable set,
    `/init` scaffolded a config in one place and every reader looked in another.
    The consumer edits a file nothing reads and every setting silently stays at
    its default.
    """
    # `.strip() or "arsenal"`, not a bare default: `os.environ.get` returns the
    # empty string for a variable that is exported and unset, and `repo_path /
    # ""` is the repo root — so every host-owned file would be scaffolded
    # straight into the top of the consumer's tree.
    home = repo_path / (os.environ.get("ARSENAL_HOME", "").strip() or "arsenal")
    # It has to land inside the repo. A task is a file in the repository —
    # versioned, and committed by the PR that opens it — so a tree outside it
    # can never reach the board, and `${ARSENAL_HOME}/tasks` as an absolute
    # path is a queue that quietly stops being git-backed. It also breaks every
    # repo-root-relative comparison (evidence paths, the rebase helper). An
    # absolute value used to reach `relative_to(repo_path)` and raise a
    # traceback halfway through an install, which is a worse way to find out.
    try:
        home.resolve().relative_to(repo_path.resolve())
    except ValueError:
        sys.exit(
            f"init: ARSENAL_HOME resolves to {home}, which is outside {repo_path}. "
            "The host tree is versioned in the repository — a task file outside it "
            "cannot be committed, so the queue would never see it. Set ARSENAL_HOME "
            "to a path inside the repo, or unset it to use arsenal/."
        )
    return home


def _upsert_overview(repo_path: Path, workspace: str, root: str, spec: str, plan: str) -> None:
    overview = _home(repo_path) / "project" / "overview.md"
    if not overview.exists():
        overview.write_text(OVERVIEW_HEADER, encoding="utf-8")
    content = overview.read_text(encoding="utf-8")
    row = f"| {workspace} | {root} | {spec} | {plan} |"

    # Match an existing row by workspace name (the first table cell) so a
    # re-run with changed root/spec/plan updates in place instead of appending
    # a duplicate.
    lines = content.splitlines()
    for i, line in enumerate(lines):
        cells = [c.strip() for c in line.split("|")[1:-1]]
        if len(cells) == 4 and cells[0] == workspace:
            if line == row:
                print(f"  overview.md: workspace {workspace} already listed")
            else:
                lines[i] = row
                overview.write_text("\n".join(lines) + "\n", encoding="utf-8")
                print(f"  overview.md: updated workspace {workspace}")
            return

    content = content.rstrip("\n") + f"\n{row}\n"
    overview.write_text(content, encoding="utf-8")
    print(f"  overview.md: added workspace {workspace}")


# The queue automation workflow. It lives outside the bundle prefix because
# GitHub only reads workflows from .github/workflows/, so it is installed
# rather than vendored — but the copy under claude-arsenal/workflows/ stays the
# source of truth, and this keeps the installed file identical to it.
_QUEUE_WORKFLOW = "arsenal-queue.yml"


def _queue_automation_setting(config: Path) -> str | None:
    """The recorded queue-automation decision: `true`, `false`, or None if never set."""
    if not config.is_file():
        return None
    for line in config.read_text(encoding="utf-8").splitlines():
        match = re.match(r"^\s*queue-automation\s*=\s*(\S+)", line)
        if match:
            return match.group(1).strip().strip('"').lower()
    return None


def _first_table_line(lines: list[str]) -> int | None:
    """Index of the first `[table]` / `[[array]]` header line, or None.

    Lines inside a multi-line array or a multi-line string are values, not
    headers, even when they start with `[` — a plain prefix test would put a
    top-level key inside the array and break the file.
    """
    depth = 0
    in_ml: str | None = None
    for i, line in enumerate(lines):
        if in_ml is None and depth == 0 and re.match(r"\s*\[", line):
            return i
        j = 0
        while j < len(line):
            if in_ml:
                end = line.find(in_ml, j)
                if end < 0:
                    break
                j, in_ml = end + 3, None
                continue
            c = line[j]
            if c == "#":
                break
            if line.startswith(('"""', "'''"), j):
                in_ml, j = line[j : j + 3], j + 3
                continue
            if c in "\"'":
                end = j + 1
                while end < len(line) and line[end] != c:
                    end += 2 if c == '"' and line[end] == "\\" else 1
                j = end + 1
                continue
            depth += c == "["
            depth -= c == "]"
            j += 1
    return None


def _upsert_bare_key(config: Path, key: str, value: str) -> None:
    """Upsert `<key> = <value>` in arsenal/config.toml, above the first table."""
    if config.is_file():
        text = config.read_text(encoding="utf-8")
        # A quoted key (`"key" = …`) is the same TOML key: match it too, or a second
        # bare copy is added and the file no longer parses.
        pat = rf"^\s*[\"']?{re.escape(key)}[\"']?\s*="
        # Only the top-level region counts: a same-named key under a [table] is a
        # different key, and rewriting it left the top-level one unset (#769).
        lines = text.rstrip("\n").split("\n")
        table_at = _first_table_line(lines)
        head = len(lines) if table_at is None else table_at
        hit = next((i for i in range(head) if re.match(pat, lines[i])), None)
        if hit is not None:
            lines[hit] = f"{key} = {value}"
        else:
            # A bare key has to go above the first [table] header — appended at
            # the end of a file that ends in `[models]` it would be read as
            # `models.<key>`, an unknown key the loader ignores, so opting out
            # of the workflow would silently stop working.
            entry = f"{key} = {value}"
            if table_at is None:
                lines.append(entry)
            else:
                lines[table_at:table_at] = [entry, ""]
        text = "\n".join(lines) + "\n"
    else:
        text = f"{key} = {value}\n"
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(text, encoding="utf-8")


def _record_queue_automation(config: Path, value: str) -> None:
    """Upsert `queue-automation = <value>` in arsenal/config.toml."""
    _upsert_bare_key(config, "queue-automation", value)


def _shipped_shas(source: Path) -> set[str]:
    """Content hashes of every shipped version of `source`, from `<source>.shipped`."""
    try:
        lines = source.with_name(source.name + ".shipped").read_text(encoding="utf-8")
    except OSError:
        return set()
    return {ln.strip() for ln in lines.splitlines() if ln.strip() and not ln.startswith("#")}


_USES_PIN = re.compile(r"^(\s*-?\s*uses:\s*)([^@\s]+)@\S+.*$", re.MULTILINE)


def _unpinned_sha(text: str) -> str:
    """Content hash with every `uses: action@ref` pin blanked out."""
    norm = _USES_PIN.sub(lambda m: f"{m.group(1)}{m.group(2)}@PIN", text.replace("\r\n", "\n"))
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


def _carry_pins(old: str, new: str, shipped_refs: set[str]) -> str:
    """`new` with each action pinned the way `old` pinned it, where `old` bumped it.

    A copy that differs from a shipped version only in its pins was bumped by
    Dependabot or by hand; refreshing it must not undo the bump (#771). A local
    ref that some shipped version used is not a bump but the old shipped pin, and
    keeping it would roll back an upstream pin update — so only refs no shipped
    version used (`ref:` lines in `<workflow>.shipped`) are carried over.
    """

    def ref(m: re.Match[str]) -> str:
        return m.group(0)[len(m.group(1)) :]

    kept = {
        m.group(2): ref(m)
        for m in _USES_PIN.finditer(old)
        if f"ref:{ref(m).split()[0]}" not in shipped_refs
    }
    return _USES_PIN.sub(lambda m: m.group(1) + kept.get(m.group(2), ref(m)), new)


def _workflow_was_committed(repo_path: Path, target: Path) -> bool | None:
    """Whether git history shows `target` was committed at some point.

    `None` when git could not answer: the caller must not read that as "never".
    """
    rel = target.relative_to(repo_path).as_posix()
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_path), "log", "--all", "-1", "--format=%h", "--", rel],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return bool(proc.stdout.strip())


_MERGE_GATE_WORKFLOW = "arsenal-merge-gate.yml"
_MERGE_GATE_MARKER = "# arsenal-merge-gate: generated by claude-arsenal's /init."


def _ci_workflow_names(repo_path: Path) -> list[str]:
    """The `name:` of every host workflow the merge gate should follow.

    arsenal's own workflows are left out: they are not CI, and following the
    gate itself would loop. The queue workflow is added back after them, when
    installed, because its run on a review is what wakes the gate. A workflow
    with no `name:` is named by its path.
    """
    names: list[str] = []
    wf_dir = repo_path / ".github" / "workflows"
    for wf in sorted([*wf_dir.glob("*.yml"), *wf_dir.glob("*.yaml")]) if wf_dir.is_dir() else []:
        if wf.name.startswith("arsenal-"):
            continue
        match = re.search(r"^name:\s*(.+?)\s*$", wf.read_text(encoding="utf-8"), re.M)
        name = match.group(1).strip("'\"") if match else f".github/workflows/{wf.name}"
        if name not in names:
            names.append(name)
    # The queue workflow pings the gate after each review (its review-ping job).
    if names and (wf_dir / _QUEUE_WORKFLOW).is_file():
        names.append("arsenal queue")
    return names


def _install_merge_gate(repo_path: Path, arsenal: Path, silent: bool = False) -> None:
    """Install .github/workflows/arsenal-merge-gate.yml, rendered for this repo (#773).

    The workflow posts merge_ready.sh's verdict as the `arsenal/merge-ready`
    status, so branch protection can require it. It is rendered, not copied:
    `workflow_run` must name the host's CI workflows, and those change, so a
    generated copy (its first line is the marker) is re-rendered on every run.
    A copy without the marker is the user's and is left alone. `merge-gate` in
    config.toml is the opt-out, and deleting a committed copy records it, as
    for the queue workflow. No CI workflow: nothing to follow, nothing installed.
    """
    source = arsenal / "workflows" / _MERGE_GATE_WORKFLOW
    if not source.is_file():
        return
    config = _home(repo_path) / "config.toml"
    setting = _config_value(config, "merge-gate")
    if setting is False:
        return
    target = repo_path / ".github" / "workflows" / _MERGE_GATE_WORKFLOW
    rel = f".github/workflows/{_MERGE_GATE_WORKFLOW}"
    if target.exists():
        if not target.read_text(encoding="utf-8").startswith(_MERGE_GATE_MARKER):
            if not silent:
                print(f"  {rel}: edited by you (no generated marker), left as is")
            return
    elif setting is True:
        committed = _workflow_was_committed(repo_path, target)
        if committed is None:  # git could not tell a delete from a never-pushed install
            return
        if committed:
            _upsert_bare_key(config, "merge-gate", "false")
            print(f"  {rel}: removed by you, recorded `merge-gate = false`; not reinstalled")
            return
    names = _ci_workflow_names(repo_path)
    if not names:
        if not silent:
            print(f"  {rel}: no CI workflow to follow, not installed")
        return
    text = source.read_text(encoding="utf-8").replace("@CI_WORKFLOWS@", json.dumps(names))
    if target.exists() and target.read_text(encoding="utf-8") == text:
        return
    new = not target.exists()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")
    if setting is None:
        _upsert_bare_key(config, "merge-gate", "true")
    print(
        f"  {rel}: {'installed' if new else 'refreshed'} (following {', '.join(names)}). "
        "It posts the merge verdict as the `arsenal/merge-ready` status; commit it. "
        "Opt out with `merge-gate = false`."
    )


def _install_queue_workflow(repo_path: Path, arsenal: Path, silent: bool = False) -> None:
    """Install .github/workflows/arsenal-queue.yml, and say plainly what it does.

    Installed by default because the whole point is that queue upkeep does not
    depend on anyone remembering it — a workflow a repo has to opt into is one
    more setup step to forget, and the sessions that most need the cleanup are
    the ones that ended badly. But a file that grants itself write access to
    issues and contents should never appear silently, so the first install
    prints exactly what it will do and what it can touch.

    Deleting the file has to be a real opt-out, and that needs a record: the
    session-start protocol runs `init.py --silent` every session, so a purely
    file-based check would reinstall a workflow the user deliberately removed —
    on every single start, re-granting write access they had revoked and
    dirtying their checkout each time. So the decision lives in
    `arsenal/config.toml`, which an upgrade never overwrites:

      * no key       — never offered here. Install it and record `true`.
      * `true`, file present — refresh/no-op, as for any vendored file.
      * `true`, file gone    — deleted since the install. Record `false`, say so
                               once, and never reinstall.
      * `false`      — opted out. Do nothing, silently. Set the key back to
                       `true` to opt in again.

    A workflow the user has edited is left alone — clobbering local changes on
    every session start is how vendored files lose people's trust. "Differs from
    the shipped copy" is not the test for that, though: an older shipped version
    differs too, so every upstream fix used to stop at every existing install
    (#470). A copy that matches a version listed in `<workflow>.shipped` is one
    nobody edited, and is refreshed. So is one whose only change is its action
    pins (a Dependabot bump): its `pins:` hash is listed too, and the refresh
    keeps those pins (#771).
    """
    source = arsenal / "workflows" / _QUEUE_WORKFLOW
    if not source.is_file():
        return
    target = repo_path / ".github" / "workflows" / _QUEUE_WORKFLOW
    config = _home(repo_path) / "config.toml"
    setting = _queue_automation_setting(config)

    if setting == "false":
        return

    if target.exists():
        if setting is None:
            _record_queue_automation(config, "true")
        target_sha = _content_sha(target)
        if _content_sha(source) == target_sha:
            if not silent:
                print(f"  .github/workflows/{_QUEUE_WORKFLOW}: up to date")
        elif target_sha in _shipped_shas(source):
            shutil.copy2(source, target)
            print(
                f"  .github/workflows/{_QUEUE_WORKFLOW}: refreshed — it was an unedited "
                "older shipped version. Commit it with the bundle update."
            )
        elif f"pins:{_unpinned_sha(target.read_text(encoding='utf-8'))}" in (
            shipped := _shipped_shas(source)
        ):
            local = target.read_text(encoding="utf-8")
            merged = _carry_pins(local, source.read_text(encoding="utf-8"), shipped)
            if merged != local.replace("\r\n", "\n"):
                target.write_text(merged, encoding="utf-8")
                print(
                    f"  .github/workflows/{_QUEUE_WORKFLOW}: refreshed, keeping your action "
                    "pins — it was a shipped version with only its pins changed. Commit it "
                    "with the bundle update."
                )
            elif not silent:
                print(f"  .github/workflows/{_QUEUE_WORKFLOW}: up to date (your action pins kept)")
        else:
            print(
                f"  .github/workflows/{_QUEUE_WORKFLOW}: differs from the shipped version "
                f"— left as is. Diff it against {source.relative_to(repo_path)} to pick up "
                "upstream changes."
            )
        return

    committed = _workflow_was_committed(repo_path, target) if setting == "true" else False
    if committed is None:
        # Cannot tell a deliberate delete from a never-pushed install: do not
        # reinstall a workflow the user may have removed; the next run retries.
        print(
            f"  .github/workflows/{_QUEUE_WORKFLOW}: missing, and git history could not be "
            "read — not reinstalled this run."
        )
        return
    if committed:
        # Committed before, gone now: the user removed it. Honour that. One only
        # ever written locally (a token without the `workflow` scope cannot push
        # it) was removed by nobody, so it falls through to a reinstall (#607).
        _record_queue_automation(config, "false")
        print(
            f"  .github/workflows/{_QUEUE_WORKFLOW}: removed by you — recorded "
            "`queue-automation = false` in arsenal/config.toml so it is not reinstalled. "
            "Merging still completes a task; only the automatic upkeep (stale claims, "
            "missing handles) is off. Set the key back to `true` to restore it."
        )
        return

    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)
    _record_queue_automation(config, "true")
    print(
        f"""
  INSTALLED .github/workflows/{_QUEUE_WORKFLOW} — GitHub now keeps the queue current:
    * a merged task PR whose `Closes` keyword did not fire closes its task anyway
    * a task PR closed WITHOUT merging releases its claim, back onto the board
    * a task file merged to the default branch gets its issue handle immediately
    * a claim held over 24h with no open PR is released (crashed session)
    * a task PR that would merge without closing anything fails its check first
  It asks GitHub for `issues: write` (close/label/comment on task issues) and
  `contents: write` (archive a merged task file). It never runs code from a pull
  request. Delete the file to opt out — that choice is recorded in
  arsenal/config.toml, so it is not reinstalled on the next session start."""
    )


# The recorded outcomes of branch_protection.py worth remembering. `skipped` is
# not one: it means a local precondition was missing (no gh, no login, no GitHub
# remote), which the next deliberate `/init` should look at again.
_PROTECTION_RECORDED = {"applied", "existing", "unavailable"}


def _config_value(config: Path, key: str) -> Any:
    """One top-level key from arsenal/config.toml, or None when unset or unreadable."""
    try:
        return tomllib.loads(config.read_text(encoding="utf-8")).get(key)
    except (OSError, tomllib.TOMLDecodeError):
        return None


def _setup_branch_protection(repo_path: Path, arsenal: Path, enabled: bool) -> bool:
    """Protect the default branch once, and record what happened.

    Never on `--silent`: that is every session start, and a GitHub API round
    trip per session to re-learn a repository setting is the wrong price. The
    outcome goes into `branch-protection` in arsenal/config.toml so a later
    `/init` does not ask again; clearing the key asks again.

    Returns whether the script saw a private repository — the one fact the
    merge-policy advice needs that no local file can give it (#463).
    """
    config = _home(repo_path) / "config.toml"
    if _config_value(config, "branch-protection"):
        return False
    if not enabled:
        _upsert_bare_key(config, "branch-protection", '"off"')
        print(
            "  branch protection: off (--no-branch-protection) — recorded in arsenal/config.toml. "
            "Nothing on GitHub stops a direct push to the default branch."
        )
        return False
    if os.environ.get("ARSENAL_BRANCH_PROTECTION", "1") == "0":
        return False
    script = arsenal / "scripts" / "branch_protection.py"
    if not script.is_file():
        return False
    print(
        "  branch protection: about to change the default branch's protection on GitHub "
        "(skip with --no-branch-protection)"
    )
    try:
        proc = subprocess.run(
            [sys.executable, str(script), "--repo-root", str(repo_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=180,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        print(f"  branch protection: not attempted ({exc}); run {script.name} by hand.")
        return False
    lines = proc.stdout.strip().splitlines()
    outcome = lines[-1].removeprefix("outcome: ").strip() if lines else ""
    for line in lines[:-1]:
        print(f"  {line}")
    if outcome in _PROTECTION_RECORDED:
        _upsert_bare_key(config, "branch-protection", f'"{outcome}"')
    return any("visibility: private" in line for line in lines)


def _require_merge_gate(repo_path: Path, arsenal: Path) -> None:
    """Add `arsenal/merge-ready` to the protection init applied, once it reports (#773).

    Only where init wrote the protection (`applied`): a rule the host wrote is
    theirs to change. branch_protection.py `--force` keeps every existing
    requirement and adds the checks that have reported on recent PRs, so until
    the gate has run on a PR this adds nothing and the next deliberate run tries
    again; before the gate is even committed, it is not tried. Recorded as
    `merge-gate-required` once the status is required.
    """
    config = _home(repo_path) / "config.toml"
    gate = repo_path / ".github" / "workflows" / _MERGE_GATE_WORKFLOW
    if (
        _config_value(config, "branch-protection") != "applied"
        or _config_value(config, "merge-gate-required") is True
        or not gate.is_file()
        or os.environ.get("ARSENAL_BRANCH_PROTECTION", "1") == "0"
        # Not pushed yet, so it cannot have reported: skip the GitHub round trip.
        or _workflow_was_committed(repo_path, gate) is not True
    ):
        return
    script = arsenal / "scripts" / "branch_protection.py"
    if not script.is_file():
        return
    try:
        proc = subprocess.run(
            [sys.executable, str(script), "--repo-root", str(repo_path), "--force"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=180,
        )
    except (OSError, subprocess.TimeoutExpired):
        return
    # The chosen checks are printed before the PUT, so the outcome line decides.
    if "arsenal/merge-ready" in proc.stdout and "outcome: applied" in proc.stdout:
        _upsert_bare_key(config, "merge-gate-required", "true")
        print("  branch protection: now requires the `arsenal/merge-ready` status")


def _report_repo_health(repo_path: Path, arsenal: Path) -> None:
    """Print the repository housekeeping that is missing (repo_health.py, read-only)."""
    script = arsenal / "scripts" / "repo_health.py"
    if os.environ.get("ARSENAL_BRANCH_PROTECTION", "1") == "0" or not script.is_file():
        return
    try:
        proc = subprocess.run(
            [sys.executable, str(script), "--repo-root", str(repo_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        return
    for line in proc.stdout.strip().splitlines()[:-1]:
        print(f"  {line}")


def _suggest_host_gate(repo_path: Path) -> str | None:
    """A starting value for `host-gate`, from the tooling the repo visibly has."""
    makefile = repo_path / "Makefile"
    if makefile.is_file():
        text = makefile.read_text(encoding="utf-8", errors="replace")
        targets = [t for t in ("lint", "test") if re.search(rf"^{t}\s*:", text, re.MULTILINE)]
        if targets:
            return "make " + " ".join(targets)
    package = repo_path / "package.json"
    if package.is_file():
        try:
            scripts = json.loads(package.read_text(encoding="utf-8")).get("scripts") or {}
        except (OSError, ValueError, AttributeError):
            scripts = {}
        steps = [f"npm run {s}" for s in ("lint",) if s in scripts]
        steps += ["npm test"] if "test" in scripts else []
        if steps:
            return " && ".join(steps)
    if (repo_path / "Cargo.toml").is_file():
        return "cargo test"
    if (repo_path / "go.mod").is_file():
        return "go test ./..."
    if (repo_path / "pyproject.toml").is_file() or (repo_path / "tests").is_dir():
        return "uv run pytest" if (repo_path / "uv.lock").is_file() else "pytest"
    return None


def _suggest_preflight_gate(repo_path: Path) -> str | None:
    """A starting value for `preflight-gate`: the fast slice, never the tests."""
    makefile = repo_path / "Makefile"
    if makefile.is_file():
        text = makefile.read_text(encoding="utf-8", errors="replace")
        for target in ("preflight", "check-fast", "lint"):
            if re.search(rf"^{target}\s*:", text, re.MULTILINE):
                return f"make {target}"
    package = repo_path / "package.json"
    if package.is_file():
        try:
            scripts = json.loads(package.read_text(encoding="utf-8")).get("scripts") or {}
        except (OSError, ValueError, AttributeError):
            scripts = {}
        if "lint" in scripts:
            return "npm run lint"
    if (repo_path / "Cargo.toml").is_file():
        return "cargo check"
    if (repo_path / "go.mod").is_file():
        return "go vet ./..."
    return None


def _report_gate_choices(repo_path: Path, private: bool = False) -> None:
    """Say out loud that `host-gate` and `merge-policy` are undecided.

    Both ship as template values, and a template value nobody looked at is a
    decision nobody made: an empty host gate enforces nothing, and `after-ci`
    in a repo with no CI waits on checks that will never report. init runs
    non-interactively, so it cannot ask — it prints, and the init skill has the
    session ask the user and write the answer (a command, or "none").

    A private repo is the same trap on a timer (#463): its Actions minutes are
    metered, and once they run out every check is absent, which `after-ci`
    reads as "wait". So there the advice is the local gates as the bar. It is
    advice only — an existing value is never rewritten.
    """
    config = _home(repo_path) / "config.toml"
    gate = _config_value(config, "host-gate")
    if isinstance(gate, str) and gate.strip():
        return
    suggestion = _suggest_host_gate(repo_path)
    wf_dir = repo_path / ".github" / "workflows"
    has_ci = wf_dir.is_dir() and any(
        not p.name.startswith("arsenal-") for p in [*wf_dir.glob("*.yml"), *wf_dir.glob("*.yaml")]
    )
    # `unavailable` is GitHub refusing branch protection — on a private repo,
    # that is the Free plan, which is also the plan with the 2,000-minute cap.
    private = private or _config_value(config, "branch-protection") == "unavailable"
    policy = _config_value(config, "merge-policy") or "after-ci"
    print(
        "\n  HOST-GATE UNSET — nothing runs before a task PR opens. Ask the user and record "
        'the answer as `host-gate` in arsenal/config.toml: a command, or "none".'
        + (f" Suggested from this repo: `{suggestion}`." if suggestion else "")
    )
    fast = _config_value(config, "preflight-gate")
    if not (isinstance(fast, str) and fast.strip()):
        fast_hint = _suggest_preflight_gate(repo_path)
        print(
            "  PREFLIGHT-GATE UNSET — review rounds after the first re-run the FULL host gate. "
            "Record a fast, change-scoped command as `preflight-gate` (it sees "
            "$ARSENAL_CHANGED_FILES; claude-arsenal/bin/select_tests.py picks its tests)."
            + (f" Suggested: `{fast_hint}`." if fast_hint else "")
        )
    if not has_ci or private:
        why = "NO CI workflow found" if not has_ci else "private repo — Actions minutes are metered"
        advice = (
            f"{why}: `after-ci` waits forever once checks stop reporting. Recommended: "
            '`always`, with a required local `host-gate` and `pre-pr-review = "required"` — '
            "the local gates become the whole bar, and nothing independent re-runs them. "
            "See claude-arsenal/references/ci-minutes.md"
        )
    else:
        advice = "CI workflows found; `after-ci-and-review` if a review bot reports on PRs"
    if policy == "never":
        advice = f"a human merges every PR until this changes, the safe start; {advice}"
    print(f"  MERGE-POLICY is `{policy}` — confirm it with the user ({advice}).")


def _acknowledged_at_install(bundle: Path) -> str:
    """The `config-acknowledged` a freshly created config.toml starts at.

    The installing version — or the newest `since` in the bundle's registry, if
    that is later (a pre-release tree whose keys already name the release they
    will ship in). A fresh host has every key this bundle knows about in front of
    it for the first time; announcing them as "new" on its first session would
    teach it to ignore the line that later matters.
    """
    ver_file = bundle / ".bundle-version"
    seeded = ver_file.read_text(encoding="utf-8").strip() if ver_file.is_file() else ""
    script = bundle / "scripts" / "arsenal_config.py"
    spec = importlib.util.spec_from_file_location("_arsenal_config_registry", script)
    if spec is None or spec.loader is None:
        return seeded
    try:
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        versions = [entry.since for entry in module.SETTINGS.values()]
        if seeded:
            versions.append(seeded)
        return str(max(versions, key=module._version))
    except (OSError, AttributeError, ValueError, SyntaxError, ImportError):
        return seeded


def _report_new_settings(repo_path: Path, arsenal: Path) -> None:
    """Print the vendored arsenal_config.py's NEW SETTING lines, if any.

    Delegated, not re-derived: the registry and the comparison both live in
    arsenal_config.py, which is also what validates the file, so the notice
    cannot disagree with the loader. Nothing is printed for a host with nothing
    new — the common case costs a session zero lines. Never fatal: a notice
    that cannot be computed is not a reason to fail the refresh.
    """
    script = arsenal / "scripts" / "arsenal_config.py"
    if not script.is_file():
        return
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        out = subprocess.run(
            [sys.executable, str(script), "--repo-root", str(repo_path), "--new-settings"],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        ).stdout
        if out.strip():
            print(out.rstrip())


def init_base(
    repo_path: Path,
    bundle_override: Path | None = None,
    silent: bool = False,
    allow_downgrade: bool = False,
    skills_profile: str | None = None,
    sections: list[str] | None = None,
    allow_stale: bool = False,
    branch_protection: bool = True,
    statusline: bool = True,
    attribution: bool | None = None,
    interview_answered: bool = False,
) -> bool:
    """True when the install ran; False when it refused (nothing written)."""
    bundle = _bundle_dir(bundle_override)
    arsenal = repo_path / "claude-arsenal"

    if not _check_upstream(bundle, not (arsenal / ".bundle-version").exists(), allow_stale):
        return False

    if not silent:
        print("Initializing claude-arsenal/...")

    # Version check — upgrade banner when behind, a hard stop when AHEAD.
    newer_installed = _check_bundle_version(bundle, arsenal)
    if newer_installed is not None:
        installed_ver, bundle_ver = newer_installed
        # Printed whatever --silent says: this is the one line that tells a
        # refresh from a revert, and the caller is usually the session-start
        # protocol, which runs silent.
        print(
            f"init: the installed bundle ({installed_ver}) is NEWER than this skill's "
            f"vendored copies ({bundle_ver}) — nothing written. Update the plugin so its "
            f"copies catch up. Never pass --allow-downgrade from a session; it is for "
            f"recovering a broken install by hand."
        )
        if not allow_downgrade:
            return False
        print(f"init: --allow-downgrade — DOWNGRADING {installed_ver} → {bundle_ver}")

    # Scaffold directories. `claude-arsenal/` is upstream's and may be
    # overwritten freely; `arsenal/` is the host's and is created once, never
    # written again by an upgrade — that separation is what lets a consumer
    # vendor the bundle without an update ever touching their tasks or config.
    for d in ["bin", "scripts", "agents"]:
        (arsenal / d).mkdir(parents=True, exist_ok=True)
    home = _home(repo_path)
    # An existing default tree while ARSENAL_HOME points somewhere else is an
    # install about to be orphaned: the tasks and config stay on disk and every
    # script starts reading past them. Scaffolding a second tree beside the
    # first is the less useful of the two answers, and it is silent.
    default_home = repo_path / "arsenal"
    if home != default_home and default_home.is_dir() and not home.exists():
        sys.exit(
            f"init: ARSENAL_HOME points at {home}, which does not exist, while "
            f"{default_home} does. Scaffolding a second host tree would leave the "
            "existing tasks and config where nothing reads them. Move it "
            f"(`mv {default_home} {home}`), or unset ARSENAL_HOME to keep using it."
        )
    # No `specs/` or `plans/`: nothing ever wrote there. `specify` and `design`
    # write `status/specification.md` / `status/plan.md`, or a workspace's
    # `project/<ws>/spec.md` / `plan.md`, and every reader of a spec looks there.
    # Two empty directories beside them read as the place specs go, which is
    # how a planning skill from another plugin ended up writing where no
    # validator, reader or gate would find its output. Existing ones are left.
    for d in ["tasks", "project", "session"]:
        (home / d).mkdir(parents=True, exist_ok=True)

    # Refresh bundle files
    if not silent:
        print("Refreshing bundle files:")
    # Run from the vendored copy, the bundle IS claude-arsenal/: nothing to copy.
    if bundle.resolve() != arsenal.resolve():
        _refresh_bundle(bundle, arsenal, silent=silent)

    # Host configuration. Seeded once and never rewritten, so a preference set
    # here survives every bundle upgrade — unlike one stored in a vendored skill,
    # which is build output and gets replaced.
    config = home / "config.toml"
    if not config.exists():
        seeded = _acknowledged_at_install(bundle)
        config.write_text(_CONFIG_TEMPLATE.replace("@BUNDLE_VERSION@", seeded), encoding="utf-8")
        print(f"  created: {config.relative_to(repo_path)}")

    # Create session handover. This is the ONLY handover the bundle scaffolds.
    # `assets/session/handover.md` used to ship as a bundle file too, so
    # `_refresh_bundle` recreated `<bundle>/session/handover.md` on every run,
    # forever, after the host tree moved to `arsenal/`. Nothing reads that copy
    # — every reader names `{home}/session/handover.md` — but an empty handover
    # is indistinguishable from a fresh install, so a session that opened the
    # wrong one concluded there was no prior context and carried on without it.
    handover = home / "session" / "handover.md"
    if not handover.exists():
        handover.write_text(HANDOVER_TEMPLATE, encoding="utf-8")
        print(f"  created: {handover.relative_to(repo_path)}")

    _retire_shadow_handover(arsenal, home, repo_path)

    # Default surface profile (gitignored — overwritten by detect_surface.sh hook)
    profile = home / "session" / "surface_profile.json"
    if not profile.exists():
        profile.write_text(json.dumps(DEFAULT_SURFACE_PROFILE, indent=2) + "\n", encoding="utf-8")
        print(f"  created: {profile.relative_to(repo_path)}")

    # .gitignore — surface profile, the statusLine-written rate-limit snapshot,
    # and the per-session dispatch-round counter (all live, machine-local state)
    # Derived from `home`, not from the literal: ignoring `arsenal/session/…`
    # for a tree that lives at `hosttree/session/` leaves machine-local state
    # stageable, which is the accident these entries exist to prevent.
    session = home.relative_to(repo_path) / "session"
    for entry in (
        "surface_profile.json",
        "rate_limits.json",
        "budget_iterations.json",
        "worktree_isolation",
        # The provenance sidecar record_isolation.sh writes beside it. Same
        # reason as the sentinel: it is an observation about THIS machine and
        # this session, not a fact about the repository.
        "worktree_isolation.why",
        "host_branch",
        # Rescue metadata is machine-local too; it was previously omitted, so a
        # forced-restore snapshot could be swept into a task commit (#140).
        "rescue_refs",
    ):
        _add_gitignore_entry(repo_path, f"{session.as_posix()}/{entry}")
    # Agent-tool workers with `isolation: worktree` run in a checkout nested
    # here. Unignored, the host's `git status` reports it as untracked and
    # worker_postcheck.sh read the worker's own tree as residue (#485).
    _add_gitignore_entry(repo_path, "/.claude/worktrees/")

    # skill-workshop's per-skill alignment report, written beside the skill it
    # audited. Author-local by design: it records what one validator run found
    # and whether each finding was fixed, dismissed or deferred, pinned to
    # file:line in whichever version of the skill was on disk that day. A
    # re-vendor moves those lines and leaves the report untracked and stale.
    # Upstream ignores the same filename; consumers never inherited the rule,
    # so a repo that ran the workshop once carried the noise from then on.
    # Not derived from `home`: the report lives beside the skill, and
    # `.claude/skills/` does not move when ARSENAL_HOME relocates the host tree.
    _add_gitignore_entry(repo_path, ".claude/skills/*/findings.md")
    # Resume notes and the per-session pointer to them (compact_resume.sh) are
    # scratch; AGENTS.md asks every longer session to write one.
    _add_gitignore_entry(repo_path, "tmp/*-notes.md")
    _add_gitignore_entry(repo_path, "tmp/.arsenal-sessions/")
    # Running the vendored scripts leaves bytecode beside them; a first
    # `git add -A` after install would otherwise commit it.
    _add_gitignore_entry(repo_path, "__pycache__/")

    # GitHub-side queue upkeep (see the function's docstring for why by default)
    _install_queue_workflow(repo_path, arsenal, silent=silent)
    _install_merge_gate(repo_path, arsenal, silent=silent)
    _add_union_attributes(repo_path, _home(repo_path) / "config.toml")

    # statusLine command feeding budget_check.sh (token-budget stop)
    _register_statusline(repo_path, enabled=statusline)

    # The other half of the token story: statusLine reports the window, this
    # bounds what each turn puts in it.
    _register_context_window(repo_path, _read_context_window(_home(repo_path) / "config.toml"))

    # Vendor the skills and wire the gate — the only path that reaches a cloud
    # session — then retire a plugin declaration an older init may have written.
    _vendor_skills(repo_path, silent=silent, profile=skills_profile, sections=sections)
    _register_gate_hook(repo_path)
    deny_rules = _deny_rules_enabled(_home(repo_path) / "config.toml")
    if deny_rules is not None:
        _register_deny_rules(repo_path, deny_rules)
    _retire_plugin_declaration(repo_path)

    # CLAUDE.md, and the README's credit line
    _inject_claude_md(repo_path)
    _add_attribution(repo_path, silent=silent, enabled=attribution)

    # The GitHub-side and config-side safety nets. Deliberate runs only: the
    # session-start refresh is --silent and must stay cheap and offline.
    if not silent:
        # Once, with branch protection: a re-run must not cost a GitHub round trip.
        config = _home(repo_path) / "config.toml"
        first = not _config_value(config, "branch-protection")
        # Branch protection changes the remote, so a first install asks before
        # it applies (#772): the setup interview's answer (or its decline, which
        # keeps the default) is what runs it, not the bare install before it.
        pending = not interview_answered and not _config_value(config, _INTERVIEW_DONE_KEY)
        if first and branch_protection and pending:
            print(
                "  branch protection: waits for the setup interview "
                "(it asks before changing GitHub settings)"
            )
            private = False
        else:
            private = _setup_branch_protection(repo_path, arsenal, branch_protection)
            if first and branch_protection:
                _report_repo_health(repo_path, arsenal)
            _require_merge_gate(repo_path, arsenal)
        _report_gate_choices(repo_path, private=private)

    # Settings a newer bundle added that this host has neither set nor
    # acknowledged — printed whatever --silent says, because session start is
    # the only place a downstream repo would ever hear about them (#496).
    _report_new_settings(repo_path, arsenal)

    ver_path = arsenal / ".bundle-version"
    if silent:
        if ver_path.exists():
            print(f"claude-arsenal {ver_path.read_text(encoding='utf-8').strip()}")
    else:
        print(f"\ninit: claude-arsenal/ ready at {repo_path}")
        print(f"init: stage everything it touched with: {_stage_command(repo_path)}")
    return True


def _strip_settings(settings: dict, repo_path: Path) -> list[str]:
    """Remove what init wrote into `settings` in place; return what was removed.

    Only entries init's own spelling of a command matches: a hook a host added
    beside ours, or a statusLine it replaced ours with, is not ours to delete.
    """
    removed: list[str] = []
    ours: set[str] = set()
    for _event, _matcher, script in _SETTINGS_HOOKS:
        ours |= {_hook_command(script), _legacy_hook_command(script)}
    hooks = settings.get("hooks")
    if isinstance(hooks, dict):
        for event in list(hooks):
            entries = hooks[event]
            if not isinstance(entries, list):
                continue
            kept_entries = []
            for entry in entries:
                inner = entry.get("hooks") if isinstance(entry, dict) else None
                if not isinstance(inner, list):
                    kept_entries.append(entry)
                    continue
                kept = [h for h in inner if not (isinstance(h, dict) and h.get("command") in ours)]
                removed += [f"hook {event}: {h['command']}" for h in inner if h not in kept]
                if kept:
                    kept_entries.append({**entry, "hooks": kept})
            if kept_entries:
                hooks[event] = kept_entries
            else:
                del hooks[event]
        if not hooks:
            del settings["hooks"]
    status = settings.get("statusLine")
    if isinstance(status, dict) and status.get("command") in {
        _hook_command(_STATUSLINE_SCRIPT),
        _legacy_hook_command(_STATUSLINE_SCRIPT),
    }:
        del settings["statusLine"]
        removed.append("statusLine")
    window = _read_context_window(_home(repo_path) / "config.toml")
    if window and settings.get("autoCompactWindow") == window:
        del settings["autoCompactWindow"]
        removed.append("autoCompactWindow")
    perms = settings.get("permissions")
    added = _read_deny_record(repo_path)["added"]
    if added and isinstance(perms, dict) and isinstance(perms.get("deny"), list):
        ours_deny = [r for r in perms["deny"] if r in added]
        if ours_deny:
            perms["deny"] = [r for r in perms["deny"] if r not in added]
            removed += [f"deny rule {r}" for r in ours_deny]
            if not perms["deny"]:
                del perms["deny"]
            if not perms:
                del settings["permissions"]
    return removed


def uninstall(repo_path: Path, bundle_override: Path | None = None, apply: bool = False) -> int:
    """Remove what init wrote, and only what is still exactly what it wrote (#600).

    A dry run by default: it prints every path it would remove and every path it
    would leave, with the reason, and touches nothing. `apply` performs the same
    plan. "Exactly what init wrote" is checked against this init's own bundle and
    skills — a file whose content differs (edited, or from another version) is
    listed and kept, never deleted. `arsenal/` is the host's data and is never
    removed; neither is anything on GitHub, which is listed as manual steps.
    """
    bundle = _bundle_dir(bundle_override)
    arsenal = repo_path / "claude-arsenal"
    remove: list[tuple[str, Callable[[], None]]] = []
    keep: list[str] = []

    def rel(path: Path) -> str:
        return path.relative_to(repo_path).as_posix()

    # 1. The bundle tree, file by file, against this init's own copy.
    if arsenal.is_dir():
        ours = (bundle / ".bundle-version").read_text(encoding="utf-8").strip()
        theirs_path = arsenal / ".bundle-version"
        theirs = theirs_path.read_text(encoding="utf-8").strip() if theirs_path.is_file() else ""
        if theirs and theirs != ours:
            keep.append(
                f"note: claude-arsenal/ is {theirs} and this init is {ours} — files that "
                f"differ between the two are kept; run {theirs}'s init.py to remove them too"
            )
        owned = _read_manifest(arsenal) or set(_bundle_files(bundle))
        # From the vendored copy the bundle IS claude-arsenal/, so a file can only
        # be checked against git, as the skills below are.
        self_bundle = bundle.resolve() == arsenal.resolve()
        if self_bundle:
            keep.append(
                "note: running from the vendored copy, so bundle files are checked against "
                "git (uncommitted changes are kept); a committed edit is not detected. Run "
                "a release's init.py to compare against what it ships"
            )
        for path in sorted(p for p in arsenal.rglob("*") if p.is_file()):
            name = path.relative_to(arsenal).as_posix()
            src = bundle / name
            if self_bundle:
                unchanged = not _locally_modified(path)
            else:
                unchanged = src.is_file() and _content_sha(src) == _content_sha(path)
            if name == _MANIFEST or (name in owned and unchanged):
                remove.append((rel(path), path.unlink))
            elif name in owned:
                keep.append(f"{rel(path)} (differs from what init wrote)")
            elif "__pycache__" not in path.parts:
                keep.append(f"{rel(path)} (not written by init)")

    # 2. Vendored skills: a marker folder whose tree is still the shipped one.
    source, dest = _source_skills_dir(), repo_path / ".claude" / "skills"
    self_vendored = dest.is_dir() and source.resolve() == dest.resolve()
    if self_vendored:
        keep.append(
            "note: running from the vendored copy, so skills are checked against git "
            "(uncommitted changes are kept), not against a bundle"
        )
    for d in sorted(dest.iterdir()) if dest.is_dir() else []:
        if not (d / _VENDOR_MARKER).is_file():
            continue
        if self_vendored:
            same = not _locally_modified(d)
        else:
            same = (source / d.name).is_dir() and _same_tree(
                source / d.name, d, _NOT_VENDORED.get(d.name, ())
            )
        if same:
            remove.append((rel(d) + "/", functools.partial(shutil.rmtree, d)))
        else:
            keep.append(f"{rel(d)}/ (differs from what init wrote; delete it by hand)")

    # 3. Settings: our hooks, statusLine and autoCompactWindow, nothing else.
    settings_path = repo_path / ".claude" / "settings.json"
    settings = _read_settings(settings_path) if settings_path.is_file() else None
    if settings_path.is_file() and settings is None:
        keep.append(f"{rel(settings_path)} (unparseable — remove the arsenal hooks by hand)")
    elif settings:
        stripped = _strip_settings(settings, repo_path)
        if stripped:

            def write_settings(s: dict = settings, p: Path = settings_path) -> None:
                if s:
                    p.write_text(json.dumps(s, indent=2) + "\n", encoding="utf-8")
                else:
                    p.unlink()

            what = "the whole file" if not settings else ", ".join(stripped)
            remove.append((f"{rel(settings_path)}: {what}", write_settings))
    deny_record = repo_path / _DENY_RECORD
    if deny_record.is_file():
        remove.append((rel(deny_record), deny_record.unlink))

    # 4. The managed CLAUDE.md block and the README badge, if untouched.
    claude_md = repo_path / "CLAUDE.md"
    for path, block, opener in (
        (claude_md, _claude_md_block(repo_path), CLAUDE_MD_MARKER),
        (repo_path / "README.md", ATTRIBUTION_BLOCK, ATTRIBUTION_OPEN),
    ):
        text = path.read_text(encoding="utf-8") if path.is_file() else ""
        if opener not in text:
            continue
        if block not in text:
            keep.append(f"{rel(path)}: the arsenal block (edited since init wrote it)")
            continue
        rest = re.sub(r"\n{3,}", "\n\n", text.replace(block, "", 1)).strip("\n")

        def write_text(p: Path = path, r: str = rest) -> None:
            if r.strip():
                p.write_text(r + "\n", encoding="utf-8")
            else:
                p.unlink()

        what = "the whole file" if not rest.strip() else "the arsenal block"
        remove.append((f"{rel(path)}: {what}", write_text))

    # 5. The queue workflow, if it is a version init shipped.
    workflow = repo_path / ".github" / "workflows" / _QUEUE_WORKFLOW
    if workflow.is_file():
        shipped = bundle / "workflows" / _QUEUE_WORKFLOW
        shas = _shipped_shas(shipped) | ({_content_sha(shipped)} if shipped.is_file() else set())
        if _content_sha(workflow) in shas:
            remove.append((rel(workflow), workflow.unlink))
        else:
            keep.append(f"{rel(workflow)} (differs from what init wrote)")

    # 5b. The merge gate, while it still carries init's generated marker.
    gate_wf = repo_path / ".github" / "workflows" / _MERGE_GATE_WORKFLOW
    if gate_wf.is_file():
        if gate_wf.read_text(encoding="utf-8").startswith(_MERGE_GATE_MARKER):
            remove.append((rel(gate_wf), gate_wf.unlink))
        else:
            keep.append(f"{rel(gate_wf)} (edited: no generated marker)")

    # 6. The review-bot config, only while it still carries init's managed header.
    for name in (".coderabbit.yaml", ".coderabbit.yml"):
        bot_cfg = repo_path / name
        if bot_cfg.is_file():
            try:
                managed = bot_cfg.read_text(encoding="utf-8").startswith(_CODERABBIT_HEADER)
            except OSError:
                managed = False
            if managed:
                remove.append((rel(bot_cfg), bot_cfg.unlink))
            else:
                keep.append(
                    f"{rel(bot_cfg)} (yours — drop any claude-arsenal path filters by hand)"
                )

    home = _home(repo_path)
    if home.is_dir():
        keep.append(
            f"{rel(home)}/ (yours: tasks, config, handover — delete it by hand to drop them)"
        )
    keep.append(".gitignore entries init added (harmless; remove by hand if you like)")
    manual = [
        "branch protection on the default branch, if init applied it "
        "(GitHub → Settings → Branches)",
        "the arsenal:* issue labels and any arsenal/claims/* branches on GitHub",
        "the CLI plugins: claude plugin uninstall core@claude-arsenal "
        "(and skill-workshop@claude-arsenal), claude plugin marketplace remove claude-arsenal",
    ]

    mode = "removing" if apply else "DRY RUN — nothing removed; would remove"
    print(f"init --uninstall: {mode} {len(remove)} item(s):")
    for what, _ in remove:
        print(f"  remove: {what}")
    for what in keep:
        print(f"  keep:   {what}")
    for what in manual:
        print(f"  manual: {what}")
    if not apply:
        print("init --uninstall: re-run with --uninstall --apply to remove the items above.")
        return 0
    for _, action in remove:
        action()
    # Directories the removal emptied, deepest first; a non-empty one stays.
    # Bytecode caches are the interpreter's output from running the bundle, not
    # anyone's work, so they go with it rather than keeping their folders alive.
    for root in (arsenal, dest):
        if root.is_dir():
            for cache in [p for p in root.rglob("__pycache__") if p.is_dir()]:
                shutil.rmtree(cache, ignore_errors=True)
            for d in sorted((p for p in root.rglob("*") if p.is_dir()), reverse=True):
                with contextlib.suppress(OSError):
                    d.rmdir()
            with contextlib.suppress(OSError):
                root.rmdir()
    print("init --uninstall: done. Commit the removal: git add -A && git commit")
    return 0


def _stage_command(repo_path: Path) -> str:
    """The `git add` for every path init may have written that exists here."""
    paths = [
        ".claude",
        "claude-arsenal",
        _home(repo_path).relative_to(repo_path).as_posix(),
        ".github",
        "CLAUDE.md",
        ".gitignore",
        ".coderabbit.yaml",
    ]
    readme = repo_path / "README.md"
    if readme.is_file() and ATTRIBUTION_OPEN in readme.read_text(encoding="utf-8"):
        paths.append("README.md")
    kept = list(dict.fromkeys(p for p in paths if (repo_path / p).exists()))
    return "git add -- " + shlex.join(kept)


def init_workspace(
    repo_path: Path,
    workspace: str,
    root: str,
    spec: str,
    plan: str,
    bundle_override: Path | None = None,
    allow_downgrade: bool = False,
    skills_profile: str | None = None,
    sections: list[str] | None = None,
    allow_stale: bool = False,
    branch_protection: bool = True,
    statusline: bool = True,
    attribution: bool | None = None,
) -> None:
    # The workspace name becomes a directory under arsenal/project/ — host-owned,
    # so a bundle upgrade never touches a workspace's spec, plan, or context.
    # Strip Windows-style trailing dots/spaces before checking (they normalize
    # to ".." on NTFS) and retain the substring ".." guard for defence-in-depth.
    normalized = workspace.rstrip(". ")
    bad = (
        not normalized
        or normalized in (".", "..")
        or ".." in workspace
        or "/" in workspace
        or "\\" in workspace
        or "|" in workspace
        or "\n" in workspace
        or "\r" in workspace
    )
    if bad or any(c in p for p in (root, spec, plan) for c in ("|", "\n", "\r")):
        sys.exit("init: invalid workspace name or paths (must not contain '|' or newlines)")

    arsenal = repo_path / "claude-arsenal"

    # Ensure base exists first. A refusal there wrote nothing, so registering a
    # workspace on top would report one ready over an uninitialized bundle.
    #
    # Also run it — on an install that already exists — when the caller named a
    # profile or a section list, because that is the only place either takes
    # effect. Accepting `--sections extract` and installing the defaults is the
    # expensive direction of silent: the caller believes the section is on, and
    # finds out when a skill they asked for is not there. `init_base` is
    # idempotent by construction (the session-start protocol runs it every
    # session), so the extra call on an existing install is a refresh.
    # A badge choice (`--attribution` or `--no-attribution`) is recorded by the
    # same call, so it counts too.
    wants_sections = skills_profile is not None or sections is not None or attribution is not None
    if (not (arsenal / "bin").is_dir() or wants_sections) and not init_base(
        repo_path,
        bundle_override,
        allow_downgrade=allow_downgrade,
        skills_profile=skills_profile,
        sections=sections,
        allow_stale=allow_stale,
        branch_protection=branch_protection,
        statusline=statusline,
        attribution=attribution,
    ):
        sys.exit("init: workspace not registered — the bundle refused to install (see above)")

    ws_dir = _home(repo_path) / "project" / workspace
    ws_dir.mkdir(parents=True, exist_ok=True)
    print(f"Registering workspace {workspace!r}...")

    stubs = {
        "spec.md": WORKSPACE_SPEC_STUB.format(name=workspace),
        "plan.md": WORKSPACE_PLAN_STUB.format(name=workspace),
        "context.md": WORKSPACE_CONTEXT_STUB.format(name=workspace),
        "handover.md": WORKSPACE_HANDOVER_STUB.format(name=workspace),
    }
    for filename, content in stubs.items():
        fp = ws_dir / filename
        if not fp.exists():
            fp.write_text(content, encoding="utf-8")
            print(f"  created: {fp.relative_to(repo_path)}")
        else:
            print(f"  exists:  {fp.relative_to(repo_path)}")

    _upsert_overview(repo_path, workspace, root, spec, plan)
    print(f"\ninit: workspace {workspace!r} ready at {ws_dir.relative_to(repo_path)}")


# The manual review command each known bot answers to, offered by the setup
# interview for the bots in `review-bots`. "request-reviewer" is not a comment:
# review_sources.py requests the bot as a reviewer instead.
#
# CodeRabbit's trigger matters more than the others: it does not auto-review a
# repo with fewer than 10 GitHub stars, but on a PUBLIC repo it still reviews
# when asked with `@coderabbitai review` (about one on-demand review per hour
# per account). On a private repo on its Free plan it posts only a summary,
# never a line review, so the local adversarial review has to stand in there.
KNOWN_BOT_TRIGGERS = {
    "coderabbitai[bot]": "@coderabbitai review",
    "gemini-code-assist[bot]": "/gemini review",
    "claude[bot]": "@claude review",
    "copilot-pull-request-reviewer[bot]": "request-reviewer",
}

# Setup-interview answers: flag dest -> config key. Each key already has a
# default in arsenal_config.py, so an unanswered question writes nothing.
_INTERVIEW_KEYS = {
    "autonomy": "autonomy",
    "verification": "verification",
    "review_budget_min": "review-budget-min",
    "bot_wait_min": "bot-wait-min",
    "bot_triggers": "bot-triggers",
    "review_preset": "review.preset",
    "always_human_paths": "review.always-human-paths",
    "digest_decisions": "review.digest-decisions",
    "merge_policy": "merge-policy",
    "review_bots": "review-bots",
}

# Recorded by every answered interview (the date) or by --interview-declined.
# While it is absent, every init run prints SETUP INTERVIEW PENDING: asking on
# a first install only meant a host installed before the interview existed, or
# whose first install skipped it, was never asked at all.
_INTERVIEW_DONE_KEY = "setup-interview"


def _arsenal_config() -> Any:
    """The bundle's arsenal_config module: one source for enums and defaults."""
    path = _BUNDLE_DIR / "scripts" / "arsenal_config.py"
    spec = importlib.util.spec_from_file_location("arsenal_config", path)
    if spec is None or spec.loader is None:
        sys.exit(f"init: cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _interview_answers(args: argparse.Namespace) -> dict[str, str]:
    """Validated interview flags as {config key: TOML value}; empty when skipped."""
    answers: dict[str, str] = {}
    for dest, key in _INTERVIEW_KEYS.items():
        raw = getattr(args, dest)
        if raw is None:
            continue
        if key in ("autonomy", "verification", "review.preset", "merge-policy"):
            allowed = _arsenal_config().ENUMS[key]
            if raw not in allowed:
                sys.exit(f"init: --{key} must be one of {', '.join(sorted(allowed))}, got {raw!r}")
            answers[key] = json.dumps(raw, ensure_ascii=False)
        elif key in ("review-budget-min", "bot-wait-min"):
            if raw < 1:
                sys.exit(f"init: --{key} must be an integer >= 1, got {raw}")
            answers[key] = str(raw)
        elif key == "review.digest-decisions":
            if raw not in ("true", "false"):
                sys.exit(f"init: --digest-decisions must be true or false, got {raw!r}")
            answers[key] = raw
        elif key == "review.always-human-paths":
            globs = [g.strip() for g in raw.split(",") if g.strip()]
            answers[key] = "[" + ", ".join(json.dumps(g, ensure_ascii=False) for g in globs) + "]"
        elif key == "bot-triggers":
            entries = [e.strip() for e in raw.split(",") if e.strip()]
            for entry in entries:
                login, sep, comment = entry.partition("=")
                if not sep or not login.strip() or not comment.strip():
                    sys.exit(f'init: --bot-triggers entries are "login=comment", got {entry!r}')
            # ensure_ascii=False: JSON escapes non-BMP characters as surrogate
            # pairs, which TOML rejects; the characters themselves are valid.
            answers[key] = "[" + ", ".join(json.dumps(e, ensure_ascii=False) for e in entries) + "]"
        elif key == "review-bots":
            answers[key] = json.dumps([b.strip() for b in raw.split(",") if b.strip()])
        else:
            answers[key] = json.dumps(raw, ensure_ascii=False)
    return answers


def _record_interview(repo_path: Path, answers: dict[str, str]) -> None:
    """Write the interview answers into arsenal/config.toml, above any table.

    Also stamps `setup-interview` with today's date — or keeps the "declined"
    the caller passed — so the PENDING line stops for good.
    """
    config = _home(repo_path) / "config.toml"
    answers = dict(answers)
    answers.setdefault(_INTERVIEW_DONE_KEY, json.dumps(datetime.date.today().isoformat()))
    for key, value in answers.items():
        if key.startswith("review."):
            _upsert_table_key(config, "review", key.split(".", 1)[1], value)
        else:
            _upsert_bare_key(config, key, value)
        print(f"  config.toml: {key} = {value}")


def _report_interview_pending(repo_path: Path) -> None:
    """Print SETUP INTERVIEW PENDING while `setup-interview` is unrecorded.

    Printed on every run, --silent and upgrades included: session start is the
    only moment a host installed without the interview would ever be asked.
    """
    if _config_value(_home(repo_path) / "config.toml", _INTERVIEW_DONE_KEY):
        return
    print(
        "SETUP INTERVIEW PENDING — arsenal/config.toml has no `setup-interview`, so nobody "
        "has answered how this repo should work (autonomy, merge-policy, review). Ask the "
        "init skill's § Setup interview with AskUserQuestion before picking up work, then "
        "pass the answers to init.py (or --interview-declined if the user skips it)."
    )


def _value_end(lines: list[str], start: int) -> int:
    """Index of the last line of the TOML value that starts on `lines[start]`.

    A multi-line array runs until its brackets balance; brackets inside quoted
    strings (a glob like `"[ab]*"`) and comments do not count.
    """
    depth, quote = 0, ""
    for i in range(start, len(lines)):
        text = lines[i] if i > start else lines[i].split("=", 1)[1]
        j = 0
        while j < len(text):
            ch = text[j]
            if quote:
                if ch == "\\" and quote == '"':
                    j += 1
                elif ch == quote:
                    quote = ""
            elif ch in "\"'":
                quote = ch
            elif ch == "#":
                break
            elif ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
            j += 1
        if depth <= 0 and not quote:
            return i
    return len(lines) - 1


def _upsert_table_key(config: Path, table: str, key: str, value: str) -> None:
    """Upsert `<key> = <value>` inside `[table]` of arsenal/config.toml, adding the table."""
    text = config.read_text(encoding="utf-8") if config.is_file() else ""
    lines = text.rstrip("\n").split("\n") if text.strip() else []
    header = re.compile(rf"^\s*\[\s*{re.escape(table)}\s*\]\s*(#.*)?$")
    head = next((i for i, ln in enumerate(lines) if header.match(ln)), None)
    entry = f"{key} = {value}"
    if head is None:
        lines += ["", f"[{table}]", entry]
    else:
        end = next(
            (i for i in range(head + 1, len(lines)) if lines[i].lstrip().startswith("[")),
            len(lines),
        )
        hit = next(
            (i for i in range(head + 1, end) if re.match(rf"\s*{re.escape(key)}\s*=", lines[i])),
            None,
        )
        if hit is None:
            lines.insert(head + 1, entry)
        else:
            lines[hit : _value_end(lines, hit) + 1] = [entry]
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text("\n".join(lines) + "\n", encoding="utf-8")


def suggest_bot_triggers(repo_path: Path) -> int:
    """Print `login=command` for each configured review bot with a known command."""
    cfg = _arsenal_config()
    try:
        values, _ = cfg.load(repo_path)
    except cfg.ConfigError as exc:
        print(f"init: {exc}", file=sys.stderr)
        return 2
    rows = [
        f"{bot}={KNOWN_BOT_TRIGGERS[bot]}"
        for bot in values["review-bots"]
        if bot in KNOWN_BOT_TRIGGERS
    ]
    print(",".join(rows))
    # Advice on stderr, so stdout stays a pasteable --bot-triggers value. Not
    # detected: whether the repo is public needs a GitHub round trip, and the
    # interview is asking the user anyway.
    if "coderabbitai[bot]" in values["review-bots"]:
        print(
            "note: CodeRabbit skips auto-review on repos under 10 stars. On a PUBLIC repo keep "
            "the `@coderabbitai review` trigger (about one on-demand review per hour); on a "
            "private Free-plan repo it posts only a summary, so the local adversarial review "
            "stands in.",
            file=sys.stderr,
        )
    return 0


# Written by init and rewritten on every run while this header is its first line;
# a repo that edits the file should drop the header so init leaves it alone.
_CODERABBIT_HEADER = "# managed by claude-arsenal init: keeps the vendored bundle out of review"


def _vendored_review_globs(repo_path: Path) -> list[str]:
    """Path globs covering what init vendored: the bundle and each marked skill."""
    globs = ["claude-arsenal/**"]
    skills = repo_path / ".claude" / "skills"
    if skills.is_dir():
        globs += [
            f".claude/skills/{d.name}/**"
            for d in sorted(skills.iterdir())
            if (d / _VENDOR_MARKER).is_file()
        ]
    return globs


def _filter_vendored_from_review_bot(repo_path: Path, silent: bool = False) -> None:
    """Keep the vendored bundle out of CodeRabbit's file count.

    An install or update PR re-vendors a few hundred files that were reviewed
    upstream. CodeRabbit counts them against its per-PR file limit and skips
    the whole PR ("Too many files"), so the host's own changes in it get no bot
    review and the merge falls back to a reviewer the implementer cannot be.
    Its limit counts only the files left after `path_filters`, so excluding the
    vendored paths keeps those PRs reviewable. Only when the host configured
    that bot; an existing unmanaged config is never edited, only advised.
    """
    bots = _config_value(_home(repo_path) / "config.toml", "review-bots")
    if not isinstance(bots, list) or "coderabbitai[bot]" not in bots:
        return
    globs = _vendored_review_globs(repo_path)
    rules = [f'    - "!{g}"' for g in globs]
    target = repo_path / ".coderabbit.yaml"
    for existing in (target, repo_path / ".coderabbit.yml"):
        if existing.exists():
            try:
                text = existing.read_text(encoding="utf-8")
            except OSError:
                return
            if text.startswith(_CODERABBIT_HEADER):
                target = existing
                break
            active = "\n".join(ln.split("#", 1)[0] for ln in text.splitlines())
            missing = [r for g, r in zip(globs, rules, strict=True) if f"!{g}" not in active]
            if missing and not silent:
                print(
                    f"  review bot: add these under reviews.path_filters in {existing.name} so "
                    "CodeRabbit does not skip install/update PRs for too many files:\n"
                    + "\n".join(missing)
                )
            return
    body = "\n".join([_CODERABBIT_HEADER, "reviews:", "  path_filters:", *rules]) + "\n"
    with contextlib.suppress(OSError):
        if target.exists() and target.read_text(encoding="utf-8") == body:
            return
        target.write_text(body, encoding="utf-8")
        if not silent:
            print(f"  review bot: wrote {target.name} (vendored bundle excluded from review)")


def _parse_sections(raw: str | None) -> list[str] | None:
    """`--sections a,b` -> ["a", "b"]. An unknown name is fatal, not ignored.

    A typo'd section is a request for skills that will not be installed, and
    silently installing fewer skills than someone asked for is the kind of
    failure nobody notices until a skill they expected does not trigger.
    """
    if raw is None:
        return None
    known = _known_sections()
    names = [part.strip() for part in raw.split(",") if part.strip()]
    unknown = sorted(set(names) - known - {_CORE_SECTION})
    if unknown:
        sys.exit(
            f"init: unknown section(s) {', '.join(unknown)} — "
            f"known sections are {', '.join(sorted(known))}"
        )
    return names


def _attribution_arg(args: argparse.Namespace) -> bool | None:
    """--attribution → True, --no-attribution → False, neither → None (keep)."""
    return True if args.attribution else False if args.no_attribution else None


def main() -> None:
    """Parse the CLI and run either a base install or a workspace registration."""
    p = argparse.ArgumentParser(description="Bootstrap or update claude-arsenal/ in a host repo.")
    p.add_argument("--repo-path", default=".", help="Path to the host repository root.")
    p.add_argument("--workspace", metavar="NAME", help="Register a workspace.")
    p.add_argument("--root", default=None, help="Workspace root dir (default: ./<NAME>/).")
    p.add_argument("--spec", default=None, help="Spec file path override.")
    p.add_argument("--plan", default=None, help="Plan file path override.")
    p.add_argument("--bundle-dir", help="Override path to plugin bundle/ (for testing).")
    p.add_argument(
        "--profile",
        choices=sorted(_PROFILES),
        help="What kind of project this is, as a starting set of skill sections: "
        + "; ".join(
            f"{name} = core" + ("".join(f" + {s}" for s in secs) if secs else " only")
            for name, secs in sorted(_PROFILES.items())
        )
        + ". Recorded as an editable [skills] table in arsenal/config.toml.",
    )
    p.add_argument(
        "--sections",
        metavar="A,B",
        help="Install exactly these skill sections (comma-separated), on top of core. "
        f"Known: {', '.join(sorted(_known_sections()))}. Overrides --profile.",
    )
    p.add_argument(
        "--list-sections",
        action="store_true",
        help="Print the capability map — every skill section this bundle ships, whether it is "
        "installed here, and the skills of the ones that are not. Writes nothing.",
    )
    p.add_argument(
        "--section",
        metavar="NAME",
        help="Detail for one section: every skill it contains, with its description. "
        "Answers whether an uninstalled skill actually fits before recommending it.",
    )
    # `--quiet` is the canon's spelling; `--silent` shipped first and keeps
    # working, so no consumer's existing invocation breaks.
    p.add_argument(
        "--quiet",
        "--silent",
        action="store_true",
        dest="silent",
        help="Suppress 'up to date' lines; only print refreshed files and version banner.",
    )
    p.add_argument(
        "--allow-downgrade",
        action="store_true",
        help="Overwrite a NEWER installed bundle with this skill's older copies.",
    )
    p.add_argument(
        "--allow-stale",
        action="store_true",
        help="Bootstrap a new repo even when this init is older than the latest release.",
    )
    p.add_argument(
        "--no-branch-protection",
        action="store_true",
        help='Do not protect the default branch on GitHub; records branch-protection = "off".',
    )
    p.add_argument(
        "--no-statusline",
        action="store_true",
        help="Do not register the project statusLine (the token-budget stop is off).",
    )
    badge = p.add_mutually_exclusive_group()
    badge.add_argument(
        "--attribution",
        action="store_true",
        help="Add the README badge (opt-in); records attribution = true.",
    )
    badge.add_argument(
        "--no-attribution",
        action="store_true",
        help="Do not add the README badge; records attribution = false.",
    )
    # The setup interview: /init asks, then passes the answers here. A flag left
    # out writes nothing, so the key keeps its default. Values are checked
    # against arsenal_config.ENUMS, loaded only when a flag is given.
    p.add_argument(
        "--autonomy",
        metavar="ask-often|ask-when-blocked|autonomous",
        help="How often a session stops to ask the user; written as `autonomy`.",
    )
    p.add_argument(
        "--verification",
        metavar="fast|balanced|strict",
        help="How deep local verification goes; written as `verification`.",
    )
    p.add_argument(
        "--review-budget-min", type=int, help="Minutes per review round; written to config."
    )
    p.add_argument(
        "--bot-wait-min",
        type=int,
        help="Minutes to wait on a silent review bot; written to config.",
    )
    p.add_argument(
        "--bot-triggers",
        metavar="LOGIN=COMMENT,...",
        help="Manual review command per bot; written as the `bot-triggers` list.",
    )
    p.add_argument(
        "--review-preset",
        metavar="solo-trust|solo-gated|team|manual",
        help="Who approves by risk tier; written as `[review] preset`.",
    )
    p.add_argument(
        "--always-human-paths",
        metavar="GLOB,...",
        help="Globs that always need a human approval; written as `[review] always-human-paths`.",
    )
    p.add_argument(
        "--digest-decisions",
        metavar="true|false",
        help="Count a digest approval as a human one; written as `[review] digest-decisions`.",
    )
    p.add_argument(
        "--merge-policy",
        metavar="always|after-ci|after-review|after-ci-and-review|never",
        help="How far a task PR must get before an agent merges it; written as `merge-policy`.",
    )
    p.add_argument(
        "--interview-declined",
        action="store_true",
        help='The user skipped the setup interview; records setup-interview = "declined" so '
        "it is not asked again.",
    )
    p.add_argument(
        "--review-bots",
        metavar="LOGIN,...",
        help="Review bots the PR loop waits on; written as `review-bots` (empty = CI-only).",
    )
    p.add_argument(
        "--suggest-bot-triggers",
        action="store_true",
        help="Print the known trigger for each bot in review-bots, as a --bot-triggers value. "
        "Writes nothing.",
    )
    p.add_argument(
        "--uninstall",
        action="store_true",
        help="List everything init wrote that is still exactly as written, and what it "
        "would leave; a dry run unless --apply is given. arsenal/ is never removed.",
    )
    p.add_argument(
        "--apply",
        action="store_true",
        help="With --uninstall: remove what the dry run lists.",
    )
    args = p.parse_args()

    repo_path = Path(args.repo_path).resolve()
    if args.apply and not args.uninstall:
        sys.exit("init: --apply only goes with --uninstall")
    if args.uninstall:
        bundle_dir = Path(args.bundle_dir) if args.bundle_dir else None
        raise SystemExit(uninstall(repo_path, bundle_dir, apply=args.apply))
    if args.suggest_bot_triggers:
        raise SystemExit(suggest_bot_triggers(repo_path))
    # Validated before the install runs, so a bad answer writes nothing at all.
    interview = _interview_answers(args)
    if args.interview_declined:
        if interview:
            sys.exit("init: --interview-declined cannot be combined with interview answers")
        interview = {_INTERVIEW_DONE_KEY: json.dumps("declined")}
    bundle_override = Path(args.bundle_dir) if args.bundle_dir else None

    # Read-only, and answered before anything else: this is what the session-start
    # protocol runs, and it must never be a path into an install.
    if args.list_sections or args.section:
        raise SystemExit(list_sections(repo_path, only=args.section))

    if args.workspace:
        name = args.workspace
        root = args.root or f"./{name}/"
        # The stubs are written under the resolved home, so the paths recorded
        # in overview.md have to point at the same place.
        ws_rel = (_home(repo_path).relative_to(repo_path) / "project" / name).as_posix()
        spec = args.spec or f"{ws_rel}/spec.md"
        plan = args.plan or f"{ws_rel}/plan.md"
        init_workspace(
            repo_path,
            name,
            root,
            spec,
            plan,
            bundle_override,
            allow_downgrade=args.allow_downgrade,
            skills_profile=args.profile,
            sections=_parse_sections(args.sections),
            allow_stale=args.allow_stale,
            branch_protection=not args.no_branch_protection,
            statusline=not args.no_statusline,
            attribution=_attribution_arg(args),
        )
        installed = True
    else:
        installed = init_base(
            repo_path,
            bundle_override,
            silent=args.silent,
            allow_downgrade=args.allow_downgrade,
            skills_profile=args.profile,
            sections=_parse_sections(args.sections),
            allow_stale=args.allow_stale,
            branch_protection=not args.no_branch_protection,
            statusline=not args.no_statusline,
            attribution=_attribution_arg(args),
            interview_answered=bool(interview),
        )
    if installed and interview:
        _record_interview(repo_path, interview)
    if installed:
        # After the interview is saved, so a fresh `--review-bots` is what it reads.
        _filter_vendored_from_review_bot(repo_path, silent=args.silent)
        _report_interview_pending(repo_path)


if __name__ == "__main__":
    # Windows consoles default to a legacy codepage (cp1252 and friends);
    # a non-ASCII line must degrade to "?", never take the process down.
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    main()
