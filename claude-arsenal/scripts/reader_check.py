#!/usr/bin/env python3
"""reader_check.py — keep every spec and plan paired with a current annotatable reader.

A spec or plan is reviewed through the HTML `create_reader.py` generates, so a
document edited after its reader was built is being reviewed in a version the
reviewer never saw. That is true whichever skill wrote the Markdown — `specify`,
`design`, or a brainstorming/planning skill from another plugin — which is why
the check keys on the path, not on who wrote it.

    reader_check.py hook                 PostToolUse payload on stdin. When the
                                         edited file is a spec or plan, prints the
                                         hook JSON that tells the session its
                                         reader is stale; when a notes export with
                                         no reviewed copy lands (by Write, or a
                                         Bash command naming it), to bake it now.
                                         Exit 0 always.
    reader_check.py branch [--base REF] [--all]
                                         The gate. Exit 1 when a spec or plan that
                                         changed since REF (default: the remote
                                         default branch) has no reader generated
                                         from its current content.
    reader_check.py reviewed [--base REF] [--all] [--index FILE]
                                         Exit 1 when a notes export (any path,
                                         `<repo>-<doc>-v<N>-<stamp>-notes.md|zip`)
                                         has no `<repo>-<doc>-v<N>-*-reviewed.md`
                                         beside it, or, with --index, a
                                         -reviewed.md that FILE does not link
                                         (default: `review-index` in config.toml).
                                         `branch` and fast_gate.sh run it too.
                                         --gate (fast_gate.sh): silent when clean,
                                         and skipped with a warning, exit 0, when
                                         the changed files cannot be listed against
                                         a base (never the whole tree).
                                         Exports under tests/**/fixtures are test
                                         data, not reviews.
    reader_check.py downloads [--all]    Reviewer exports sitting in a Downloads
                                         folder, or one of `export-dirs` /
                                         ARSENAL_EXPORT_DIRS, that this repo does
                                         not track.
                                         Exit 0 always.

A spec or plan is any of: `status/specification.md`, `status/plan.md`,
`<home>/project/*/{spec,plan}.md`, `docs/**/specs/*.md`, `docs/**/plans/*.md`
(`<home>` is `ARSENAL_HOME`, default `arsenal`).

Its reader is `<dir>/<repo>-<doc>-v<N>-<stamp>-reader.html`, <doc> being `spec` /
`plan` for the canonical documents and the stem otherwise — or, from before
readers were dated, `<dir>/<stem>-reader.html` / `<dir>/{spec,plan}-reader.html`
(plus `docs/spec-reader/` for a workspace spec). A reader current for the
document carries the document's digest in its `arsenal-source-sha256` meta; one
generated before that meta existed is judged by time instead — newer than the
document passes.

Exit: 0 clean, 1 stale or missing reader (`branch`), 2 usage error.
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

sys.path.insert(0, str(Path(__file__).resolve().parent))
import arsenal_config

META_RE = re.compile(r'<meta name="arsenal-source-sha256" content="([0-9a-f ]*)">')
# `<project>-<spec|plan>-notes-<date>-r<N>.md` (older readers), or the reader's own
# naming, `<repo>-<doc>-v<N>-<YYYY-MM-DD[-HHMM]>-notes.md` — `.zip` when its notes
# carry pictures.
EXPORT_RE = re.compile(r"^(?P<prefix>.+)-(?:spec|plan)-notes-.+\.md$")
DATED_EXPORT_RE = re.compile(r"^(?P<stem>.+)-v\d+-\d{4}-\d{2}-\d{2}(?:-\d{4})?-notes\.(?:md|zip)$")
# The same name split at the stamp: `<repo>-<doc>-v<N>` is what an export and its
# `--bake`d copy share — the export is stamped when it was exported, the reviewed
# copy when it was baked.
EXPORT_DOC_RE = re.compile(r"^(?P<doc>.+-v\d+)-\d{4}-\d{2}-\d{2}(?:-\d{4})?-notes\.(?:md|zip)$")
# Localized names a desktop gives the Downloads folder, beside whatever
# `xdg-user-dir DOWNLOAD` and XDG_DOWNLOAD_DIR report.
DOWNLOAD_NAMES = ("Downloads", "Download", "Descargas", "Téléchargements", "Scaricati")


def _home_parts() -> tuple[str, ...]:
    home = os.environ.get("ARSENAL_HOME", "").strip() or "arsenal"
    return PurePosixPath(home.replace("\\", "/")).parts


def is_doc(rel: str) -> bool:
    """True when the repo-relative path names a spec or plan."""
    p = PurePosixPath(rel.replace("\\", "/"))
    name = p.name
    if (
        not name.endswith(".md")
        or name.endswith(("-annotated.md", "-notes.md", "-reader.md", "-reviewed.md"))
        or "-notes-" in name
    ):
        return False
    if str(p) in ("status/specification.md", "status/plan.md"):
        return True
    home = _home_parts()
    parts = p.parts
    if (
        len(parts) == len(home) + 3
        and parts[: len(home)] == home
        and parts[len(home)] == "project"
        and name in ("spec.md", "plan.md")
    ):
        return True
    return len(parts) >= 3 and parts[0] == "docs" and parts[-2] in ("specs", "plans")


def reader_candidates(rel: str) -> list[str]:
    """Repo-relative names (glob patterns for the dated form) a reader of `rel` may have."""
    p = PurePosixPath(rel.replace("\\", "/"))
    kind = "plan" if p.stem == "plan" else "spec"
    doc = kind if p.stem in ("spec", "specification", "plan") else p.stem
    dirs = [p.parent]
    if p.name == "spec.md" and "project" in p.parts:
        dirs.append(PurePosixPath("docs/spec-reader"))
    out = []
    for d in dirs:
        out.append(str(d / f"*-{glob.escape(doc)}-v*-*-reader.html"))
        out += [str(d / f"{p.stem}-reader.html"), str(d / f"{kind}-reader.html")]
    return list(dict.fromkeys(out))


CREATE_READER = "uv run --with markdown python3 claude-arsenal/scripts/create_reader.py"


def regenerate_command(rel: str) -> str:
    parent = PurePosixPath(rel.replace("\\", "/")).parent
    return f"{CREATE_READER} --input {rel} --output-dir {parent}"


def _git(root: Path, *args: str) -> str | None:
    try:
        out = subprocess.run(
            ["git", "-C", str(root), *args], capture_output=True, text=True, check=False
        )
    except OSError:
        return None
    return out.stdout if out.returncode == 0 else None


# ---------------------------------------------------------------- hook


def hook(stdin: str) -> int:
    try:
        payload = json.loads(stdin)
    except json.JSONDecodeError:
        return 0
    if not isinstance(payload, dict):
        return 0
    tool_input = payload.get("tool_input") or {}
    if not isinstance(tool_input, dict):
        return 0
    root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or payload.get("cwd") or Path.cwd())
    command = tool_input.get("command")
    if isinstance(command, str):
        if "-notes" in command:
            _bake_now(root)
        return 0
    raw = tool_input.get("file_path")
    if not isinstance(raw, str) or not raw:
        return 0
    target = Path(raw)
    if not target.is_absolute():
        target = root / target
    try:
        rel = target.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        top = _git(target.parent, "rev-parse", "--show-toplevel")
        if not top:
            return 0
        try:
            rel = target.resolve().relative_to(Path(top.strip()).resolve()).as_posix()
        except ValueError:
            return 0
    if EXPORT_DOC_RE.match(target.name):
        top = _git(target.parent, "rev-parse", "--show-toplevel")
        if top:
            repo = Path(top.strip()).resolve()
            name = target.resolve().relative_to(repo).as_posix()
            _say_bake(unbaked_exports(repo, [name]))
        return 0
    if not is_doc(rel):
        return 0
    msg = (
        f"{rel} changed, so its annotatable reader is stale. Before handing it over or "
        f"building on it, regenerate it — `{regenerate_command(rel)}` — and give the user "
        "the HTML (claude-arsenal/references/annotatable-reader.md)."
    )
    if rel.startswith("docs/"):
        msg += (
            " In an arsenal repo spec work goes through `specify` (status/specification.md) "
            "and plan work through `design` (status/plan.md)."
        )
    _say(msg)
    return 0


def _say(msg: str) -> None:
    print(
        json.dumps(
            {"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": msg}}
        )
    )


def _say_bake(exports: list[str]) -> None:
    if exports:
        _say(
            "A notes export has no reviewed copy. Bake it now, before editing the document "
            "it annotates, and commit both together: "
            + "; ".join(f"`{bake_command(rel)}`" for rel in exports)
        )


def _bake_now(root: Path) -> None:
    """The unbaked exports a shell command (cp, mv, unzip) just left uncommitted."""
    top = _git(root, "rev-parse", "--show-toplevel")
    if top is None:
        return
    repo = Path(top.strip())
    try:
        _say_bake(unbaked_exports(repo, _changed_files(repo, "HEAD", False)))
    except RuntimeError:
        return  # no commit yet; the gate still catches it


# ---------------------------------------------------------------- branch gate


def _default_base(root: Path) -> str | None:
    head = _git(root, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD")
    candidates = [head.strip()] if head else []
    candidates += ["origin/main", "origin/master", "main", "master"]
    for ref in candidates:
        if _git(root, "rev-parse", "--verify", "--quiet", ref + "^{commit}"):
            return ref
    return None


def _changed_docs(root: Path, base: str | None, all_docs: bool) -> list[str]:
    return [n for n in _changed_files(root, base, all_docs) if is_doc(n)]


def _changed_at(root: Path, rel: str) -> float:
    """When the file last changed: mtime if it has uncommitted edits, else its last commit."""
    path = root / rel
    dirty = _git(root, "status", "--porcelain", "--", rel)
    if not dirty:
        stamp = (_git(root, "log", "-1", "--format=%ct", "--", rel) or "").strip()
        if stamp.isdigit():
            return float(stamp)
    return path.stat().st_mtime


def reader_status(root: Path, rel: str) -> tuple[bool, str]:
    text = (root / rel).read_text(encoding="utf-8")
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    existing = sorted(
        {
            f.relative_to(root).as_posix()
            for pattern in reader_candidates(rel)
            for f in root.glob(pattern)
            if f.is_file()
        }
    )
    if not existing:
        return False, "no reader"
    for cand in existing:
        m = META_RE.search((root / cand).read_text(encoding="utf-8", errors="replace"))
        if m is None:
            if _changed_at(root, cand) >= _changed_at(root, rel):
                return True, cand
        elif digest in m.group(1).split():
            return True, cand
    return False, f"{', '.join(existing)} built from an older version"


def branch(root: Path, base: str | None, all_docs: bool, index: str | None = None) -> int:
    top = _git(root, "rev-parse", "--show-toplevel")
    if top is None:
        print("reader_check: not a git repository", file=sys.stderr)
        return 2
    root = Path(top.strip())
    if base is None and not all_docs:
        base = _default_base(root)
    try:
        unbaked = reviewed(root, base, all_docs, index)
        docs = _changed_docs(root, base, all_docs)
    except RuntimeError as exc:
        print(f"reader_check: cannot list the changed files: {exc}", file=sys.stderr)
        return 2
    if unbaked:
        print(
            f"reader_check: {unbaked} review record(s) incomplete; bake each export before "
            "the document moves on and commit it with the export"
            + (f", linked from {index}" if index else "")
        )
    stale = []
    for rel in docs:
        ok, why = reader_status(root, rel)
        if not ok:
            stale.append((rel, why))
    if not stale:
        print(f"reader_check: {len(docs)} spec/plan document(s) checked, every reader current")
        return 1 if unbaked else 0
    for rel, why in stale:
        print(f"  ✗ {rel}: {why} — regenerate: {regenerate_command(rel)}")
    print(
        f"reader_check: {len(stale)} spec/plan document(s) changed without a current reader; "
        "regenerate, hand the HTML over, and commit it with the document"
    )
    return 1


# ---------------------------------------------------------------- reviewed copies


def _git_names(root: Path, *args: str) -> list[str]:
    """Paths from a git listing, NUL-split so non-ASCII names come back unquoted.

    Raises RuntimeError when git fails: an empty list there would certify a
    tree the check never saw (a mistyped --base, say).
    """
    out = _git(root, *args, "-z")
    if out is None:
        raise RuntimeError(f"git {' '.join(args)} failed")
    return [n for n in out.split("\0") if n]


def _changed_files(root: Path, base: str | None, all_files: bool) -> list[str]:
    names: set[str] = set()
    if all_files or base is None:
        names.update(_git_names(root, "ls-files"))
    else:
        names.update(_git_names(root, "diff", "--name-only", f"{base}...HEAD"))
        names.update(_git_names(root, "diff", "--name-only", "HEAD"))
    names.update(_git_names(root, "ls-files", "--others", "--exclude-standard"))
    return sorted(n for n in names if (root / n).is_file())


def _is_fixture(rel: str) -> bool:
    """True under `tests/**/fixtures`: an export a test reads is not a review."""
    parts = PurePosixPath(rel).parts[:-1]
    return "fixtures" in parts and bool({"test", "tests"} & set(parts[: parts.index("fixtures")]))


def unbaked_exports(root: Path, files: list[str]) -> list[str]:
    """Notes exports, at any path, with no `--bake`d `-reviewed.md` beside them.

    The export is the review; the reviewed copy is how anyone reads it later. A
    document bumped without one can only be rebuilt from history, so the bake
    is due the moment the export lands, whatever folder the document lives in.
    """
    missing = []
    for rel in files:
        m = EXPORT_DOC_RE.match(PurePosixPath(rel).name)
        if m is None or _is_fixture(rel):
            continue
        folder = (root / rel).parent
        if not any(folder.glob(f"{glob.escape(m.group('doc'))}-*-reviewed.md")):
            missing.append(rel)
    return missing


LINK_RE = re.compile(r"\]\(<?([^)>\s]+)")
# Fenced blocks and code spans render as code, so a link inside them is not one.
FENCE_RE = re.compile(r"^(```|~~~).*?^\1", re.S | re.M)
SPAN_RE = re.compile(r"(`+)[^`\n].*?\1")


def unindexed_reviewed(root: Path, files: list[str], index: str) -> list[str]:
    """`-reviewed.md` copies the host's index of review rounds does not link to.

    Compares link destinations, resolved from the index's folder, with the
    file itself: a mention in prose or code, or a link to a longer name that
    ends the same way, does not count.
    """
    path = root / index
    text = path.read_text(encoding="utf-8") if path.is_file() else ""
    text = SPAN_RE.sub("", FENCE_RE.sub("", text))
    linked = {
        os.path.normpath(path.parent / unquote(m.group(1).split("#")[0]))
        for m in LINK_RE.finditer(text)
    }
    return [
        rel
        for rel in files
        if rel.endswith("-reviewed.md") and os.path.normpath(root / rel) not in linked
    ]


def bake_command(rel: str, source: str = "<the document as reviewed>") -> str:
    return (
        f"{CREATE_READER} --input {source} "
        f"--notes {rel} --bake --output-dir {PurePosixPath(rel).parent}"
    )


# The digest the reader rendered, as its export's `review-notes` block carries it.
EXPORT_SOURCE_RE = re.compile(
    r'^<!--\s*review-notes\s.*?"source":"([0-9a-f]{64})[" ]', re.MULTILINE
)


def _digest(data: bytes) -> str:
    """`create_reader.source_digest` of file bytes: the text with universal newlines."""
    return hashlib.sha256(data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")).hexdigest()


def _export_digest(path: Path) -> str | None:
    try:
        if path.suffix == ".zip":
            with zipfile.ZipFile(path) as z:
                name = next((n for n in z.namelist() if n.endswith(".md")), None)
                text = z.read(name).decode("utf-8", "replace") if name else ""
        else:
            text = path.read_text(encoding="utf-8", errors="replace")
    except (OSError, zipfile.BadZipFile):
        return None
    m = EXPORT_SOURCE_RE.search(text)
    return m.group(1) if m else None


def find_source(root: Path, digest: str) -> tuple[str | None, str] | None:
    """(commit, path) of the Markdown with this digest; commit None for the working tree.

    Searches the tree, then the last 500 commits that touched Markdown, newest first.
    """
    for rel in (_git(root, "ls-files", "-z", "--", "*.md") or "").split("\0"):
        if rel and (root / rel).is_file() and _digest((root / rel).read_bytes()) == digest:
            return None, rel
    log = _git(
        root, "-c", "core.quotepath=off", "log", "-n", "500", "--no-renames",
        "--diff-filter=AM", "--format=commit %h", "--name-only", "--", "*.md",
    )  # fmt: skip
    pairs: list[tuple[str, str]] = []
    commit = ""
    for line in (log or "").splitlines():
        if line.startswith("commit "):
            commit = line.split()[1]
        elif line:
            pairs.append((commit, line))
    out = subprocess.run(
        ["git", "-C", str(root), "cat-file", "--batch"],
        input="".join(f"{c}:{p}\n" for c, p in pairs).encode("utf-8"),
        capture_output=True,
        check=False,
    ).stdout
    at = 0
    for pair in pairs:
        end = out.find(b"\n", at)
        if end < 0:
            break
        head, at = out[at:end].split(), end + 1
        if head[-1] == b"missing":
            continue
        size = int(head[-1])
        if _digest(out[at : at + size]) == digest:
            return pair
        at += size + 1
    return None


def _bake_advice(root: Path, rel: str) -> str:
    """The bake command, naming the reviewed text when the export's digest finds it."""
    digest = _export_digest(root / rel)
    found = find_source(root, digest) if digest else None
    if found is None:
        return f"bake it: {bake_command(rel)}"
    commit, source = found
    if commit is None:
        return f"bake it: {bake_command(rel, shlex.quote(source))}"
    # The whole tree, not just the document: its relative pictures and clips must resolve.
    tree = "tmp/as-reviewed"
    return (
        "the document has moved on; bake the text that was reviewed: "
        f"git worktree add --detach {tree} {commit} && "
        f"{{ {bake_command(rel, shlex.quote(f'{tree}/{source}'))}; "
        f"rc=$?; git worktree remove --force {tree}; (exit $rc); }}"
    )


def reviewed(root: Path, base: str | None, all_files: bool, index: str | None) -> int:
    """Print what is missing; return the number of problems (0 clean)."""
    files = _changed_files(root, base, all_files)
    problems = 0
    for rel in unbaked_exports(root, files):
        problems += 1
        print(f"  ✗ {rel}: no reviewed copy — {_bake_advice(root, rel)}")
    if index:
        for rel in unindexed_reviewed(root, files, index):
            problems += 1
            print(f"  ✗ {rel}: not linked from {index}")
    return problems


def reviewed_cmd(
    root: Path, base: str | None, all_files: bool, index: str | None, gate: bool
) -> int:
    top = _git(root, "rev-parse", "--show-toplevel")
    if top is None:
        print("reader_check: not a git repository", file=sys.stderr)
        return 2
    root = Path(top.strip())
    base = base or (None if all_files else _default_base(root))
    skipped = "reader_check: review-record check skipped:"
    if gate and base is None:
        print(f"{skipped} no base branch to compare with", file=sys.stderr)
        return 0
    try:
        n = reviewed(root, base, all_files, index)
    except RuntimeError as exc:
        if gate:
            print(f"{skipped} {exc} (shallow clone?)", file=sys.stderr)
            return 0
        print(f"reader_check: cannot list the changed files: {exc}", file=sys.stderr)
        return 2
    if n:
        print(f"reader_check: {n} review record(s) incomplete")
    elif not gate:
        print("reader_check: every notes export has its reviewed copy")
    return 1 if n else 0


# ---------------------------------------------------------------- downloads


def extra_export_dirs(root: Path) -> list[Path]:
    """`export-dirs` from config.toml plus ARSENAL_EXPORT_DIRS; relative to the repo."""
    listed = os.environ.get("ARSENAL_EXPORT_DIRS", "").split(os.pathsep)
    listed += arsenal_config.setting("export-dirs", root)
    return [root / Path(os.path.expandvars(d)).expanduser() for d in listed if d.strip()]


def download_dirs(extra: list[Path] | None = None) -> list[Path]:
    home = Path.home()
    dirs: list[Path] = []
    env = os.environ.get("XDG_DOWNLOAD_DIR", "").strip()
    if env:
        dirs.append(Path(os.path.expandvars(env)))
    if shutil.which("xdg-user-dir"):
        try:
            out = subprocess.run(
                ["xdg-user-dir", "DOWNLOAD"], capture_output=True, text=True, check=False
            ).stdout.strip()
        except OSError:
            out = ""
        if out:
            dirs.append(Path(out))
    dirs += [home / n for n in DOWNLOAD_NAMES]
    dirs += extra or []
    seen: list[Path] = []
    for d in dirs:
        # xdg-user-dir answers $HOME for an unset directory; that is not a Downloads folder.
        if d.is_dir() and d.resolve() != home.resolve() and d.resolve() not in seen:
            seen.append(d.resolve())
    return seen


def _project_prefixes(root: Path) -> set[str]:
    top = (_git(root, "rev-parse", "--show-toplevel") or "").strip()
    names = {Path(top).name if top else root.resolve().name}
    remote = (_git(root, "remote", "get-url", "origin") or "").strip()
    m = re.search(r"([^/:]+?)(?:\.[gG][iI][tT])?/?$", remote)
    if m:
        names.add(m.group(1))
    return {re.sub(r"[^a-z0-9]+", "-", n.lower()).strip("-") for n in names} - {""}


def _pictures_untracked(archive: Path, files: set[str]) -> bool:
    """True when the export's pictures are not all tracked beside its Markdown.

    The pictures are the `.zip` members that are not the notes file; each is
    tracked when it sits beside a tracked file of the archive's stem (the Markdown
    links `<stem>-img/NN.ext` relative to itself, so the same path elsewhere does
    not resolve), wherever the committer put that pair. An archive that
    cannot be read is judged by its Markdown alone, as before.
    """
    try:
        with zipfile.ZipFile(archive) as z:
            members = [
                n
                for n in z.namelist()
                if not n.endswith("/") and not n.lower().endswith((".md", ".markdown", ".json"))
            ]
    except (zipfile.BadZipFile, OSError):
        return False
    homes = {PurePosixPath(t).parent for t in files if PurePosixPath(t).stem == archive.stem} or {
        PurePosixPath(".")
    }
    return any(not any(str(h / m) in files for h in homes) for m in members)


def stray_exports(root: Path, all_projects: bool = False) -> list[Path]:
    # By stem: a .zip export is done with once its unzipped `.md` is committed —
    # with its pictures: a tracked Markdown alone leaves them out of the commit.
    files = {n for n in (_git(root, "ls-files") or "").splitlines()}
    tracked = {
        PurePosixPath(n).stem
        for n in files
        if "-notes-" in n or n.endswith(("-notes.md", "-notes.zip"))
    }
    tracked_zips = {PurePosixPath(n).stem for n in files if n.endswith(".zip")}
    prefixes = _project_prefixes(root)
    found = []
    top = (_git(root, "rev-parse", "--show-toplevel") or "").strip()
    for d in download_dirs(extra_export_dirs(Path(top) if top else root)):
        notes = set(d.glob("*-notes-*.md")) | set(d.glob("*-notes.md")) | set(d.glob("*-notes.zip"))
        for f in sorted(notes):
            if f.stem in tracked and not (
                f.suffix == ".zip" and f.stem not in tracked_zips and _pictures_untracked(f, files)
            ):
                continue
            m = EXPORT_RE.match(f.name)
            dated = DATED_EXPORT_RE.match(f.name)
            if m:
                ours = m.group("prefix") in prefixes
            elif dated:
                # `<repo>-<doc>`: the repo is a prefix of it, the doc whatever follows.
                ours = any(dated.group("stem").startswith(p + "-") for p in prefixes)
            else:
                continue
            if all_projects or ours:
                found.append(f)
    return found


def downloads_warnings(root: Path, all_projects: bool = False) -> list[str]:
    return [
        f"{f} is a reviewer export this repo does not track — move it beside the spec or "
        "plan it annotates and commit it with the revision it drives"
        for f in stray_exports(root, all_projects)
    ]


# ---------------------------------------------------------------- entry


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("hook", help="PostToolUse payload on stdin")
    b = sub.add_parser("branch", help="fail on a spec/plan changed without a current reader")
    b.add_argument("--base", help="ref to diff against (default: the remote default branch)")
    b.add_argument("--all", action="store_true", help="check every spec/plan, changed or not")
    b.add_argument("--index", help="file that must link every -reviewed.md (e.g. a reviews page)")
    r = sub.add_parser("reviewed", help="fail on a notes export with no reviewed copy")
    r.add_argument("--base", help="ref to diff against (default: the remote default branch)")
    r.add_argument("--all", action="store_true", help="check every export, changed or not")
    r.add_argument("--index", help="file that must link every -reviewed.md (e.g. a reviews page)")
    r.add_argument("--gate", action="store_true", help="skip, don't fail, when no base resolves")
    d = sub.add_parser("downloads", help="reviewer exports left in a Downloads folder")
    d.add_argument("--all", action="store_true", help="any project's exports, not only this one's")
    args = parser.parse_args(argv)
    root = Path.cwd()
    if args.cmd == "hook":
        return hook(sys.stdin.read())
    if args.cmd in ("branch", "reviewed") and not args.index:
        top = _git(root, "rev-parse", "--show-toplevel")
        try:
            values, _ = arsenal_config.load(Path(top.strip()) if top else root)
        except arsenal_config.ConfigError as exc:
            print(f"reader_check: {exc}", file=sys.stderr)
            return 2
        args.index = values["review-index"] or None
    if args.cmd == "branch":
        return branch(root, args.base, args.all, args.index)
    if args.cmd == "reviewed":
        return reviewed_cmd(root, args.base, args.all, args.index, args.gate)
    for line in downloads_warnings(root, args.all):
        print(f"  ⚠ {line}")
    return 0


if __name__ == "__main__":
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
