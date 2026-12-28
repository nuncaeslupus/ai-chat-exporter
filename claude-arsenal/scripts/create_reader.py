#!/usr/bin/env python3
"""create_reader.py — generate an annotatable HTML + Markdown reader from a spec or plan.

Auto-discovers spec source(s):
  1. --input FILE      single specification file
  2. --input-dir DIR   scans DIR/*/spec.md (workspace mode)
  3. auto (no flags): looks for arsenal/project/*/spec.md,
                      then falls back to status/specification.md

Outputs are named `<repo>-<doc>-v<N>-<YYYY-MM-DD-HHMM>` so a downloaded reader says what it
is: <repo> is the git toplevel's directory name, <doc> is `spec` / `plan` for the
canonical documents and the input stem for any other (so documents sharing a
directory keep separate readers), N is the document's `**Revision**:` header line
(1 without one), and the stamp is the local date and time of the run
($SOURCE_DATE_EPOCH, read as UTC, when set). Written to --output-dir (default: the
single input's directory, or docs/spec-reader/ in workspace mode):
  <name>-reader.html    self-contained HTML reader, one note field after each section
                        that has body text (none on a bare heading); notes auto-save
                        in the browser and the Export button saves a Markdown file
  <name>-annotated.md   same document as Markdown with the same note slots
  <name>-reader.md      the copy GitHub renders: the document, its pictures as files in
  <name>-img/           <name>-img/ (JPEG, downscaled to --picture-width when Pillow is
                        importable) and every seeded note as a GitHub alert under its
                        section. With --bake it is <name>-reviewed.md. This is the
                        link to give out; --no-markdown skips it.
--output FILE names the HTML explicitly instead (the Markdown goes beside it).
Earlier generated readers of the same document in that directory are removed, and
so is an earlier annotated file whose slots are all still empty.

The Export button names its download the same way, stamped with the export's time:
`<repo>-<doc>-v<N>-<YYYY-MM-DD-HHMM>-notes.md`.
Raw tags whose content a browser swallows (<title>, <script>, <style>, <textarea>…)
are escaped, so a bare placeholder like <title> shows as text instead of hiding the
rest of the document.
A fenced ```drawspec block (a drawspec JSON document) is validated and rendered to
inline SVG in the HTML; the annotated Markdown keeps the JSON source. The command is
$ARSENAL_DRAWSPEC when set, else `drawspec` on PATH, else `uvx --from
'drawspec>=0.2,<0.3' drawspec` (PyPI). A diagram that fails
validation, or no way to run drawspec, fails the run — nothing is written. A document
with no drawspec fence never runs it.
The HTML carries a digest of every source it rendered, which is how
`reader_check.py` tells a current reader from a stale one.
A returned export belongs in {output-dir} beside the reader — it is part of the
project, not a scratch file. Seed a rebuilt reader from one with
`--notes <that file>`; it is Markdown with the note data embedded in a trailing
comment, and a plain JSON object is accepted too ({output-dir}/notes.json is
still read when --notes is not given). Notes are keyed by stable section IDs and are
re-injected into both output artifacts.

Requires: pip install markdown   (or: uv run --with markdown python3 create_reader.py)

Usage (run from repo root):
    uv run --with markdown python3 claude-arsenal/scripts/create_reader.py
    uv run --with markdown python3 claude-arsenal/scripts/create_reader.py \\
        --input status/specification.md --output-dir status
    uv run --with markdown python3 claude-arsenal/scripts/create_reader.py \\
        --input-dir arsenal/project --output-dir docs/spec-reader
    uv run --with markdown python3 claude-arsenal/scripts/create_reader.py \\
        --input status/plan.md --output-dir status
"""

import argparse
import base64
import contextlib
import hashlib
import json
import mimetypes
import os
import re
import shlex
import shutil
import subprocess
import sys
import zipfile
import zlib
from collections.abc import Callable
from datetime import UTC, datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import page_core

try:
    import markdown
except ImportError:
    print(
        "✗ 'markdown' package not found. Install it: pip install markdown\n"
        "  or run: uv run --with markdown python3 create_reader.py",
        file=sys.stderr,
    )
    sys.exit(2)

_md = markdown.Markdown(extensions=["tables", "fenced_code", "sane_lists", "attr_list"])

HEADING_RE = re.compile(r"^(#{2,3})\s+(.*)$")
NUM_RE = re.compile(r"^(\d+(?:\.\d+)*)[.)]?\s+(.*)$")
HR_RE = re.compile(r"^-{3,}\s*$")


# ---------------------------------------------------------------- Markdown parsing


def normalize_list_indent(text: str) -> str:
    """Promote 1-3 space list indents to 4 spaces for python-markdown (HTML path only)."""
    out = []
    in_code_block = False
    for ln in text.split("\n"):
        if ln.strip().startswith("```"):
            in_code_block = not in_code_block
        if not in_code_block:
            m = re.match(r"^( {1,3})([-*+]|\d+[.)])(\s)", ln)
            if m:
                ln = "    " + ln[len(m.group(1)) :]
        out.append(ln)
    return "\n".join(out)


# ---------------------------------------------------------------- drawspec diagrams

# A spec or plan draws its pictures as drawspec documents — JSON that says what the
# diagram means, laid out and rendered by the tool — rather than as hand-written SVG
# or ASCII art. The HTML reader shows the render; the Markdown keeps the source.
DRAWSPEC_ENV = "ARSENAL_DRAWSPEC"
# PyPI, pinned to a known-good range so a host's reader does not change under it.
DRAWSPEC_PACKAGE = "drawspec>=0.2,<0.3"
DRAWSPEC_OPEN_RE = re.compile(r"^(?P<ind>[ \t]*)(?P<fence>`{3,}|~{3,})[ \t]*drawspec[ \t]*$")
_drawspec_cmd: list[str] | None = None
# What render_diagrams.py writes around a fence for GitHub: an image of the diagram and
# a collapsed wrapper for the source. The reader draws the fence itself, so it drops both.
SOURCE_OPEN = "<details><summary>Diagram source</summary>"
GITHUB_RENDER_RE = re.compile(
    r"^[ \t]*(!\[[^\]]*\]\([^)]*\)[ \t]*<!-- drawspec-render -->|"
    + re.escape(SOURCE_OPEN)
    + r")[ \t]*$"
)


class DrawspecError(Exception):
    """A diagram that cannot be drawn: the run fails and writes nothing."""


def drawspec_command() -> list[str]:
    """$ARSENAL_DRAWSPEC, else `drawspec` on PATH, else uvx from PyPI (pinned range)."""
    global _drawspec_cmd
    if _drawspec_cmd is not None:
        return _drawspec_cmd
    override = os.environ.get(DRAWSPEC_ENV, "").strip()
    if override:
        cmd = shlex.split(override)
        if not shutil.which(cmd[0]):
            raise DrawspecError(f"${DRAWSPEC_ENV} is set to {override!r}, which is not runnable")
    elif shutil.which("drawspec"):
        cmd = ["drawspec"]
    elif shutil.which("uvx"):
        cmd = ["uvx", "--quiet", "--from", DRAWSPEC_PACKAGE, "drawspec"]
    else:
        raise DrawspecError(
            "this document has ```drawspec diagrams, and drawspec cannot be run here. "
            f"Install uv (uvx runs {DRAWSPEC_PACKAGE!r} from PyPI), `pip install drawspec` "
            f"to put it on PATH, or set ${DRAWSPEC_ENV} to the command"
        )
    _drawspec_cmd = cmd
    return cmd


def run_drawspec(action: str, source: str, where: str) -> str:
    """Run `drawspec <action> -` on source; stdout on success, DrawspecError otherwise."""
    cmd = drawspec_command()
    try:
        proc = subprocess.run(
            [*cmd, action, "-"],
            input=source,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=600,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise DrawspecError(f"{where}: `{' '.join(cmd)} {action}` did not run — {exc}") from None
    if proc.returncode != 0:
        detail = (proc.stdout + proc.stderr).strip() or f"exit {proc.returncode}"
        raise DrawspecError(f"{where}: drawspec {action} refused it —\n{detail}")
    return proc.stdout


def extract_drawspec(text: str) -> tuple[str, list[tuple[str, str]]]:
    """Swap each ```drawspec fence for a placeholder line; return (text, [(token, json)])."""
    lines = text.split("\n")
    out: list[str] = []
    blocks: list[tuple[str, str]] = []
    i = 0
    while i < len(lines):
        m = DRAWSPEC_OPEN_RE.match(lines[i])
        if not m:
            out.append(lines[i])
            i += 1
            continue
        fence = m.group("fence")
        j = i + 1
        while j < len(lines):
            close = lines[j].strip()
            if close and set(close) == {fence[0]} and len(close) >= len(fence):
                break
            j += 1
        token = f"DRAWSPEC-FIGURE-{len(blocks)}-END"
        body = [
            ln[len(m.group("ind")) :] if ln.startswith(m.group("ind")) else ln
            for ln in lines[i + 1 : j]
        ]
        blocks.append((token, "\n".join(body)))
        # Drop what render_diagrams.py wrote around the fence for GitHub: the image
        # before it, and the collapsed wrapper whose close follows it.
        wrapped = False
        while out and (not out[-1].strip() or GITHUB_RENDER_RE.match(out[-1])):
            wrapped |= SOURCE_OPEN in out.pop()
        if wrapped:
            k = j + 1
            while k < len(lines) and not lines[k].strip():
                k += 1
            if k < len(lines) and lines[k].strip() == "</details>":
                j = k
        out += ["", m.group("ind") + token, ""]
        i = j + 1
    return "\n".join(out), blocks


# Elements whose content the browser does not render as body text: a bare
# `<title>` placeholder in prose became the page's title and hid everything after
# it (#517). Code spans and fences are already escaped by markdown; this catches
# the raw tags it passes through. Applied before drawspec SVG goes in, so a
# diagram's own <title>/<style> survive.
SWALLOWING_TAG_RE = re.compile(
    r"<(/?)(title|script|style|textarea|iframe|noscript|noembed|noframes|xmp|plaintext)\b",
    re.IGNORECASE,
)


def escape_swallowing_tags(html: str) -> str:
    return SWALLOWING_TAG_RE.sub(r"&lt;\1\2", html)


FIELD_LINE_RE = re.compile(r"^\*\*[^*\n]+\*\*:")


def break_field_lines(text: str) -> str:
    """Keep a run of `**Key**: value` header lines one per line in HTML.

    Markdown joins consecutive lines into one paragraph, so a spec's
    `**Revision**` / `**Status**` lines rendered as a single run-on sentence.
    """
    lines = text.split("\n")
    for i in range(len(lines) - 1):
        if FIELD_LINE_RE.match(lines[i]) and FIELD_LINE_RE.match(lines[i + 1]):
            lines[i] = lines[i].rstrip() + "  "
    return "\n".join(lines)


# The reader is light only; an SVG's own dark-mode ink would go pale on its white page.
DARK_MEDIA_RE = re.compile(
    r"@media\s*\(prefers-color-scheme:\s*dark\)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}"
)


def render_md(text: str, where: str = "", svgs: list[str] | None = None) -> str:
    """Markdown to HTML, drawspec fences drawn inline; each SVG is also appended to `svgs`."""
    text, diagrams = extract_drawspec(text)
    _md.reset()
    html = escape_swallowing_tags(_md.convert(normalize_list_indent(break_field_lines(text))))
    for n, (token, source) in enumerate(diagrams, 1):
        label = f"{where}, drawspec block {n}" if where else f"drawspec block {n}"
        run_drawspec("validate", source, label)
        svg = run_drawspec("render", source, label).strip()
        if not svg.startswith("<svg"):
            raise DrawspecError(f"{label}: drawspec render produced no SVG")
        if svgs is not None:
            svgs.append(svg)
        figure = f'<figure class="drawspec">{DARK_MEDIA_RE.sub("", svg)}</figure>'
        html = html.replace(f"<p>{token}</p>", figure).replace(token, figure)
    return html


def render_inline(text: str) -> str:
    _md.reset()
    out = escape_swallowing_tags(_md.convert(text).strip())
    if out.startswith("<p>") and out.endswith("</p>"):
        out = out[3:-4]
    return out


def strip_inline_md(text: str) -> str:
    text = re.sub(r"`(.*?)`", r"\1", text)
    text = re.sub(r"\*\*(.*?)\*\*", r"\1", text)
    text = re.sub(r"\*(.*?)\*", r"\1", text)
    text = re.sub(r"_(.*?)_", r"\1", text)
    return text.strip()


def slug(text: str) -> str:
    """A filename-safe stem. Never empty, and never the same for two titles.

    It names the export file and the reader's storage namespace, so a title
    that is entirely non-ASCII or punctuation ("项目") stripped down to nothing
    produced `-spec-notes-….md`. Falling back to a fixed `doc` fixed the empty
    name and gave every such title the SAME name: two readers then shared an
    export filename and a localStorage namespace, so one project's notes came
    up under another's headings. The digest keeps the fallback stable across
    runs — the namespace has to survive regeneration — while telling two of
    them apart.
    """
    text_slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    if text_slug:
        return text_slug
    return (
        "doc-" + hashlib.sha1(text.encode("utf-8"), usedforsecurity=False).hexdigest()[:8]
    )  # a name, not a signature


def parse_doc(raw: str) -> tuple[str, str, list[dict]]:
    """Return (h1_title, intro_md, [sections])."""
    lines = raw.split("\n")
    h1 = ""
    i = 0
    h1_found = False
    in_code_block = False
    while i < len(lines):
        line = lines[i]
        if line.strip().startswith("```"):
            in_code_block = not in_code_block
        if not in_code_block:
            m = re.match(r"^#\s+(.*)$", line)
            if m:
                h1 = m.group(1).strip()
                i += 1
                h1_found = True
                break
        i += 1
    if not h1_found:
        i = 0
    intro_lines: list[str] = []
    in_code_block = False
    while i < len(lines):
        line = lines[i]
        if line.strip().startswith("```"):
            in_code_block = not in_code_block
        if not in_code_block and HEADING_RE.match(line):
            break
        intro_lines.append(line)
        i += 1
    sections: list[dict] = []
    cur: dict | None = None
    while i < len(lines):
        line = lines[i]
        if line.strip().startswith("```"):
            in_code_block = not in_code_block
        m = HEADING_RE.match(line) if not in_code_block else None
        if m:
            if cur:
                sections.append(cur)
            cur = {"level": len(m.group(1)), "heading": m.group(2).strip(), "body": []}
        else:
            if cur is not None:
                cur["body"].append(line)
        i += 1
    if cur:
        sections.append(cur)

    def clean(block_lines: list[str]) -> str:
        kept = [ln for ln in block_lines if not HR_RE.match(ln)]
        while kept and kept[0].strip() == "":
            kept.pop(0)
        while kept and kept[-1].strip() == "":
            kept.pop()
        return "\n".join(kept)

    intro_md = clean(intro_lines)
    for s in sections:
        s["body_md"] = clean(s["body"])
    return h1, intro_md, sections


IMG_SRC_RE = re.compile(r'(<img\b[^>]*?\ssrc=")([^"]+)(")')
MEDIA_SRC_RE = re.compile(r'(<(?:img|video)\b[^>]*?\ssrc=")([^"]+)(")')
# A clip in a screens review is written like a picture, `![what moves](clips/s07.webm)`,
# and plays as a muted loop with controls (pause, replay). It starts itself once loaded
# unless the reader asked for reduced motion; the handler is inline so only a page
# with a clip carries it.
VIDEO_EXTS = {".mp4", ".webm", ".m4v", ".mov"}
CLIP_IMG_RE = re.compile(r'<img\b[^>]*?\ssrc="([^"]+\.(?:mp4|webm|m4v|mov))"[^>]*>', re.I)
ALT_RE = re.compile(r'\salt="([^"]*)"')
# An embedded file over this many bytes makes the one-file page slow on a phone.
EMBED_WARN_BYTES = 2_000_000


def clips_to_video(html: str) -> str:
    """Turn each picture whose source is a video file into a looping, muted <video>."""

    def swap(m: re.Match[str]) -> str:
        alt = ALT_RE.search(m.group(0))
        label = f' aria-label="{alt.group(1)}" title="{alt.group(1)}"' if alt else ""
        return (
            f'<video class="clip" src="{m.group(1)}"{label} muted loop playsinline controls '
            'preload="auto" onloadeddata="if(!matchMedia(\'(prefers-reduced-motion: reduce)\')'
            '.matches)this.play().catch(function(){})"></video>'
        )

    return CLIP_IMG_RE.sub(swap, html)


def inline_images(html: str, base: Path, where: str) -> str:
    """Embed each local image or clip as a data: URI, so the reader stays one file.

    A screens review is opened from a Downloads folder or a phone, where a relative
    `shots/s01.png` resolves to nothing. Remote and data: sources are left alone; a
    missing file is warned about and left as written.
    """
    html = clips_to_video(html)

    def swap(m: re.Match[str]) -> str:
        src = m.group(2)
        if re.match(r"^(?:[a-z][a-z0-9+.-]*:|//)", src, re.I):
            return m.group(0)
        f = base / src.replace("%20", " ")
        if not f.is_file():
            print(f"⚠  {where}: image {src} not found — left as a link", file=sys.stderr)
            return m.group(0)
        raw = f.read_bytes()
        if len(raw) > EMBED_WARN_BYTES:
            print(
                f"⚠  {where}: {src} is {len(raw) / 1e6:.1f} MB, embedded in the page — "
                "trim or shrink it so the review opens quickly on a phone",
                file=sys.stderr,
            )
        mime = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        data = base64.b64encode(raw).decode("ascii")
        return f"{m.group(1)}data:{mime};base64,{data}{m.group(3)}"

    return MEDIA_SRC_RE.sub(swap, html)


def build_part(file_md: str, code: str, part_label: str, title: str, source: str = "") -> dict:
    """Parse one document into a structured part with stable ids/labels."""
    where = source or title
    base = Path(source).parent if source else Path.cwd()
    h1, intro_md, sections = parse_doc(file_md)
    items: list[dict] = []
    used: set[str] = set()

    def mk(domid_base: str) -> str:
        d = "s-" + slug(domid_base)
        n = d
        k = 1
        while n in used:
            k += 1
            n = f"{d}-{k}"
        used.add(n)
        return n

    if intro_md.strip():
        domid = mk(f"{code}-intro")
        svgs: list[str] = []
        items.append(
            {
                "domid": domid,
                "key": f"{code} · intro",
                "chip": "overview",
                "title_html": "Preamble &amp; scope",
                "label": "Preamble & scope",
                "level": 2,
                "body_html": inline_images(
                    render_md(intro_md, f"{where} § preamble", svgs), base, where
                ),
                "toc": "Preamble & scope",
                "raw_body": intro_md,
                "svgs": svgs,
                "base": base,
            }
        )
    for s in sections:
        heading = s["heading"]
        m = NUM_RE.match(heading)
        if m:
            num, rest = m.group(1), m.group(2)
            chip = f"§{num}"
            key = f"{code} §{num}"
            title_html = render_inline(rest)
            label = f"§{num} {strip_inline_md(rest)}"
            toc = f"§{num} {strip_inline_md(rest)}"
            domid = mk(f"{code}-{num}")
        else:
            chip = "▸"
            title_html = render_inline(heading)
            plain = strip_inline_md(heading)
            key = f"{code} › {plain}"
            label = plain
            toc = plain
            domid = mk(f"{code}-{slug(plain)[:32]}")
        svgs = []
        items.append(
            {
                "domid": domid,
                "key": key,
                "chip": chip,
                "title_html": title_html,
                "label": label,
                "level": s["level"],
                "body_html": inline_images(
                    render_md(s["body_md"], f"{where} § {strip_inline_md(heading)}", svgs),
                    base,
                    where,
                ),
                "toc": toc,
                "raw_body": s["body_md"],
                "svgs": svgs,
                "base": base,
            }
        )
    return {
        "code": code,
        "part_label": part_label,
        "title": title,
        "h1": h1,
        "items": items,
    }


# ---------------------------------------------------------------- Source discovery

# The input stem decides which document this is, the same way it already decides the
# title. A plan and a spec want different badges and different output filenames, and
# nothing else about the reader changes between them.
DOC_KINDS = {"plan": ("PLAN", "Plan", "plan"), "screens": ("SCREENS", "Screens", "screens")}
# The header line `specify` / `design` write, read only above the first section.
REVISION_RE = re.compile(r"^\*\*Revision\*\*:\s*r?(\d+)\b", re.MULTILINE)


def doc_revision(raw: str) -> int | None:
    """The document's `**Revision**: N`, or None when its header has none."""
    header = re.split(r"^## ", raw, maxsplit=1, flags=re.MULTILINE)[0]
    m = REVISION_RE.search(header)
    return int(m.group(1)) if m else None


def source_digest(raw: str) -> str:
    """What `reader_check.py` compares against: sha256 of the text as read."""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


DEFAULT_DOC_KIND = ("SPEC", "Specification", "spec")
# Stems whose reader is `<kind>-reader.html`; any other stem gets `<stem>-reader.html`.
CANONICAL_STEMS = {"spec", "specification", "plan", "screens"}


def doc_kind(stem: str) -> tuple[str, str, str]:
    """Return (badge code, part label, output basename) for a document stem."""
    return DOC_KINDS.get(stem.lower().replace("_", "-"), DEFAULT_DOC_KIND)


def doc_version(parts: list[tuple[str, dict]]) -> int:
    """The `**Revision**` of a single document, else 1.

    A workspace reader renders several documents, so it has no one revision.
    """
    revision = parts[0][1].get("revision") if len(parts) == 1 else None
    return revision or 1


def repo_name(cwd: Path) -> str:
    """The repository's name for filenames: the git toplevel's directory, else cwd's."""
    try:
        top = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            cwd=cwd,
            capture_output=True,
            text=True,
            check=False,
        ).stdout.strip()
    except OSError:
        top = ""
    return Path(top).name if top else cwd.resolve().name


def generation_time() -> datetime:
    """Now, local time — or $SOURCE_DATE_EPOCH (UTC) when set, for reproducible output."""
    epoch = os.environ.get("SOURCE_DATE_EPOCH", "").strip()
    if epoch.isdigit():
        return datetime.fromtimestamp(int(epoch), tz=UTC)
    return datetime.now()


def output_stem(repo: str, doc: str, version: int, stamp: str) -> str:
    """`<repo>-<doc>-v<N>-<YYYY-MM-DD-HHMM>`: what a reader is, readable from a
    Downloads folder. The time, not just the date, keeps two documents reviewed the
    same day (one per workspace) and a regenerated reader apart (#517)."""
    return f"{slug(repo)}-{slug(doc)}-v{version}-{stamp}"


GENERATED_SUFFIXES = ("-reader.html", "-annotated.md", "-reader.md")
NOTE_SLOT_RE = re.compile(r"^> \*\*✎ Notes\*\*", re.MULTILINE)
EMPTY_SLOT = "> _(your notes here — replace this line)_"


def superseded(out_dir: Path, prefix: str, legacy: str, keep: set[Path]) -> list[Path]:
    """Earlier readers of the same document in out_dir: other versions and stamps
    (`YYYY-MM-DD-HHMM`, or the date-only `YYYY-MM-DD` used before), and the undated
    `<legacy>-reader.html` / `-annotated.md` names used before that."""
    dated = re.compile(
        rf"^{re.escape(prefix)}-v\d+-\d{{4}}-\d{{2}}-\d{{2}}(?:-\d{{4}})?"
        r"-(?:reader\.html|reader\.md|annotated\.md)$"
    )
    found = {f for f in out_dir.glob(f"{prefix}-v*") if dated.match(f.name)}
    found |= {
        out_dir / f"{legacy}{s}" for s in GENERATED_SUFFIXES if (out_dir / f"{legacy}{s}").is_file()
    }
    kept = {k.resolve() for k in keep}
    return sorted(f for f in found if f.is_file() and f.resolve() not in kept)


def remove_superseded(paths: list[Path], inputs: set[Path] | None = None) -> None:
    """Delete earlier generated readers — but never an annotated file someone typed into.

    The HTML is pure output (its notes live in the browser, keyed by a namespace
    that does not change with the filename). An annotated Markdown file is where a
    reviewer may have written notes by hand, so it goes only while every slot is
    still the placeholder.
    """
    for f in paths:
        if f.name.endswith("-reader.md"):
            # The GitHub copy is pure output too; its pictures go with it unless a
            # committed reviewed copy of the same run still links them.
            stem = f.name.removesuffix("-reader.md")
            img = f.parent / f"{stem}-img"
            # A picture this run reads as a note input keeps its folder; the
            # superseded Markdown itself still goes below.
            root = img.resolve()
            if not img.is_dir() or (f.parent / f"{stem}-reviewed.md").exists():
                pass
            elif any(p.resolve().is_relative_to(root) for p in inputs or ()):
                print(f"ℹ  kept {img}: this run reads pictures from it", file=sys.stderr)
            else:
                shutil.rmtree(img)
        elif f.suffix == ".md":
            text = f.read_text(encoding="utf-8", errors="replace")
            slots = len(NOTE_SLOT_RE.findall(text))
            if not slots or text.count(EMPTY_SLOT) != slots:
                print(
                    f"ℹ  kept {f}: notes were typed into it — move them, then delete it",
                    file=sys.stderr,
                )
                continue
        f.unlink()
        print(f"ℹ  removed superseded {f}", file=sys.stderr)


def collect_parts_single(spec_path: Path) -> list[tuple[str, dict]]:
    """Single-file mode: one part from the document at spec_path."""
    code, label, basename = doc_kind(spec_path.stem)
    raw = spec_path.read_text(encoding="utf-8")
    part = build_part(raw, code, label, spec_path.stem.replace("-", " ").title(), str(spec_path))
    part["source_sha256"] = source_digest(raw)
    part["revision"] = doc_revision(raw)
    return [(basename, part)]


def collect_parts_workspace(workspace_dir: Path) -> list[tuple[str, dict]]:
    """Workspace mode: scan workspace_dir/*/spec.md alphabetically."""
    parts = []
    for spec_file in sorted(workspace_dir.glob("*/spec.md")):
        ws_name = spec_file.parent.name
        code = ws_name.upper()[:8]
        raw = spec_file.read_text(encoding="utf-8")
        part = build_part(raw, code, "Workspace", ws_name.replace("-", " ").title(), str(spec_file))
        part["source_sha256"] = source_digest(raw)
        parts.append(("workspace", part))
    return parts


def auto_discover(cwd: Path) -> tuple[str, list[tuple[str, dict]]]:
    """Detect mode and collect parts; returns (mode, parts)."""
    # arsenal/ first: that is where specs live now, in the host's own tree. The
    # old location is still checked so a repo that has not run the migration yet
    # gets its spec read rather than a "no spec found" that looks like an empty
    # project.
    for ws_dir in (cwd / "arsenal" / "project", cwd / "claude-arsenal" / "project"):
        if ws_dir.is_dir() and any(ws_dir.glob("*/spec.md")):
            return "workspace", collect_parts_workspace(ws_dir)
    single = cwd / "status" / "specification.md"
    if single.is_file():
        return "single", collect_parts_single(single)
    print(
        "✗ No spec found. Run from the repo root with a status/specification.md or "
        "arsenal/project/*/spec.md present, or pass --input / --input-dir.",
        file=sys.stderr,
    )
    sys.exit(1)


def infer_title(cwd: Path) -> str:
    """Infer project title from git remote name or directory name."""
    try:
        import subprocess

        remote = subprocess.check_output(
            ["git", "remote", "get-url", "origin"], cwd=cwd, stderr=subprocess.DEVNULL, text=True
        ).strip()
        match = re.search(r"([^/:]+?)(?:\.[gG][iI][tT])?/?$", remote)
        name = match.group(1) if match else ""
        if name:
            return name.replace("-", " ").replace("_", " ").title()
    except Exception:  # noqa: S110  # the git remote is only a nicer title; fall back to the dir name
        pass
    return cwd.name.replace("-", " ").replace("_", " ").title()


# The Export button writes Markdown for a human to read, with the note data
# embedded verbatim in a trailing HTML comment so that the same file can be read
# back. Seeding used to demand a `notes.json` nothing produces — a reviewer who
# followed the instructions with the file the page had just handed them got a
# JSON decode error.
# Anchored to the start of a line, because that is what separates the block the
# export writes from a QUOTATION of it. Both places a marker can be quoted put it
# mid-line — a note is rendered as `> …` prose, and a note that mentions the
# marker also carries it inside a JSON string, which cannot hold a raw newline.
MARKER_RE = re.compile(r"^[ \t]*<!--[ \t]*SPEC-NOTES-DATA\s*", re.MULTILINE)
DOC_LINE_RE = re.compile(r"^<!-- SPEC-NOTES-DOC (\S+) -->$", re.MULTILINE)
VERSION_RE = re.compile(r"-v\d+$")
# What a reviewed copy must not carry into git history unread: an email address, or
# a home directory that names its user. Names of people cannot be matched; the
# reference asks for a read of the notes as well.
PERSONAL_RE = re.compile(
    r"[\w.+-]+@[\w-]+\.[\w.-]+|/home/[^/\s]+|/Users/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+"
)


# An export with pictures is a .zip of `<base>.md` + `<base>-img/NN.ext`; the
# Markdown maps note keys to those paths in this block, beside SPEC-NOTES-DATA.
PICTURES_RE = re.compile(r"^[ \t]*<!--[ \t]*SPEC-NOTES-PICTURES\s*", re.MULTILINE)
PICTURE_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
}
NOTES_EXTS = (".md", ".markdown", ".json")


def notes_text(path: Path) -> str:
    """The export's Markdown (or JSON): the file itself, or the notes file inside a .zip."""
    if path.suffix.lower() != ".zip":
        return path.read_text(encoding="utf-8")
    try:
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if n.lower().endswith(NOTES_EXTS)]
            if not names:
                raise ValueError("the .zip holds no notes file (.md)")
            return z.read(names[0]).decode("utf-8")
    except zipfile.BadZipFile as exc:
        raise ValueError(f"not a readable .zip — {exc}") from None


def read_note_pictures(
    path: Path, sources: set[Path] | None = None
) -> tuple[dict[str, list[str]], list[str]]:
    """({note key: [data URL, …]}, [missing paths]) from an export's SPEC-NOTES-PICTURES block.

    A .zip export resolves each path inside the archive; an unzipped `.md`
    resolves it beside itself, never outside that folder.
    """
    text = notes_text(path)
    matches = list(PICTURES_RE.finditer(text))
    if not matches:
        return {}, []
    try:
        loaded, _ = json.JSONDecoder().raw_decode(text, matches[-1].end())
    except ValueError:
        return {}, ["(the SPEC-NOTES-PICTURES block is not valid JSON)"]
    if not isinstance(loaded, dict):
        return {}, []
    zf = zipfile.ZipFile(path) if path.suffix.lower() == ".zip" else None
    base = path.parent.resolve()

    def fetch(rel: str) -> bytes | None:
        if zf is not None:
            names = zf.namelist()
            leaf = "/" + rel.rsplit("/", 1)[-1]
            hit = rel if rel in names else next((n for n in names if n.endswith(leaf)), None)
            if not hit:
                return None
            try:
                return zf.read(hit)
            except (zipfile.BadZipFile, zlib.error, RuntimeError, NotImplementedError):
                # A damaged member (failed CRC, bad deflate stream): this picture
                # is reported, the notes and the other pictures still seed.
                return None
        f = (base / rel).resolve()
        if not (f.is_file() and f.is_relative_to(base)):
            return None
        if sources is not None:
            sources.add(f)
        return f.read_bytes()

    out: dict[str, list[str]] = {}
    missing: list[str] = []
    try:
        for key, rels in loaded.items():
            if not isinstance(rels, list):
                continue
            for rel in rels:
                data = fetch(rel) if isinstance(rel, str) else None
                mime = PICTURE_MIME.get(Path(str(rel)).suffix.lower())
                if data is None or mime is None:
                    missing.append(str(rel))
                    continue
                url = f"data:{mime};base64,{base64.b64encode(data).decode()}"
                out.setdefault(key, []).append(url)
    finally:
        if zf is not None:
            zf.close()
    return out, missing


def read_notes(path: Path) -> dict:
    """Notes from an exported reader file: raw JSON, or the block the export embeds."""
    text = notes_text(path)
    try:
        loaded = json.loads(text)
    except ValueError:
        # The LAST marker, not the first: the block is trailing, and the notes
        # above it are the reviewer's own prose. Searching forward found a note
        # that quoted the marker, decoded nothing there, and rejected the whole
        # export — so the reader was regenerated without the notes it was handed
        # (#239).
        matches = list(MARKER_RE.finditer(text))
        if not matches:
            raise ValueError(
                "no notes found — expected a JSON object, or a Markdown export "
                "carrying its SPEC-NOTES-DATA block"
            ) from None
        # Where the object ENDS is the decoder's answer, not a regex's. Matching
        # `{.*?}` up to a `-->` ended the block at the first `}` a note happened
        # to contain, and truncated JSON reads as unparseable — so a reviewer
        # whose note quoted a `-->` got their notes dropped, silently enough
        # that the regenerated file overwrote them.
        try:
            loaded, _ = json.JSONDecoder().raw_decode(text, matches[-1].end())
        except ValueError as exc:
            raise ValueError(f"the SPEC-NOTES-DATA block is not valid JSON — {exc}") from None
    if not isinstance(loaded, dict):
        raise ValueError("the notes are not a JSON object")
    # Every note is text, and `build_markdown` calls `.strip()` on it. A file
    # spelling one as a number or an object raised an AttributeError out of the
    # build; it is bad input, and it gets the message every other bad input gets.
    bad = [k for k, v in loaded.items() if not isinstance(v, str)]
    if bad:
        raise ValueError(f"note values must be strings; not for: {', '.join(sorted(bad)[:5])}")
    return loaded


# ---------------------------------------------------------------- HTML build


def has_note_field(
    it: dict, seed_notes: dict, seed_pictures: dict[str, list[str]] | None = None
) -> bool:
    """One note field per section with something to comment on — never on a bare heading.

    Splitting on ## and ### gives each option its own slot, but a heading
    followed straight by a subheading has no body of its own: a field there sat
    under a title with nothing to annotate, and read as a field placed at
    random. A seeded note keeps its field, so a note written against an earlier
    revision is never dropped by a rebuild. A picture-only note counts too: its
    text is empty, and without a field the picture would land under "Unplaced
    notes" although its section still exists.
    """
    return (
        bool(it["body_html"].strip())
        or bool(seed_notes.get(it["domid"], "").strip())
        or bool((seed_pictures or {}).get(it["domid"]))
    )


def esc(t: str) -> str:
    return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def display_label(parts: list[tuple[str, dict]], title: str, single_label: str) -> str:
    """What the page calls the document: its own `# heading` when it is one document.

    "Project — Specification" on every reader of a project told two of them apart
    only by date; the heading says which part of the project this one is. A heading
    that repeats the project name drops that prefix, since the title already says it.
    """
    if len(parts) != 1:
        return single_label
    h1 = strip_inline_md(parts[0][1].get("h1") or "").strip()
    low, name = h1.lower(), title.strip().lower()
    if name and low.startswith(name):
        h1 = h1[len(name) :].lstrip(" -—–:·|").strip()
    return h1 or single_label


def build_html(
    parts: list[tuple[str, dict]],
    title: str,
    gen_date: str,
    seed_notes: dict | None = None,
    single_label: str = "Specification",
    doc_slug: str = "spec",
    ns_key: str | None = None,
    export_stem: str | None = None,
    baked: bool = False,
    seed_pictures: dict[str, list[str]] | None = None,
    since: dict | None = None,
) -> str:
    """The self-contained HTML reader.

    `since` is `{"label", "hashes"}` from an earlier version (`--since`): the page
    marks what is new or changed against it.

    `baked` renders the seed notes as read-only boxes in place of note fields:
    the reviewed copy committed beside the export (`--bake`).

    `export_stem` is `<repo>-<doc>-v<N>`, the part of the reader's own filename
    before the stamp; the Export button appends the export's own stamp and `-notes.md`.
    """
    seed_notes = seed_notes or {}
    total_notes = sum(
        has_note_field(it, seed_notes, seed_pictures) for _, p in parts for it in p["items"]
    )
    # `ns_key` is the output stem when it is not the kind: two design docs in
    # one folder are two readers, and a namespace keyed on the kind alone let
    # one's notes surface under the other's headings.
    # The revision is part of it too. Every file:// page shares one localStorage
    # origin, so a namespace fixed at `-v1` brought revision N's notes, already
    # applied, back into revision N+1's empty fields. A rebuild of the same
    # revision keeps its notes; carrying unapplied ones forward is `--notes`.
    ls_ns = slug(title) + f"-{ns_key or doc_slug}-v{doc_version(parts)}:"

    # One document is one part: its sections go straight into the contents and
    # under the page title, without a part band repeating the title a third time.
    single = len(parts) == 1
    toc = ['<details class="toc"><summary>Contents</summary>']
    if single:
        toc.append('<ul class="toc-flat">')
        for it in parts[0][1]["items"]:
            cls = "" if it["level"] == 2 else ' class="sub"'
            toc.append(f'<li{cls}><a href="#{it["domid"]}">{esc(it["toc"])}</a></li>')
        toc.append("</ul>")
    for _kind, p in [] if single else parts:
        head = esc(p["title"])
        if p["part_label"] != single_label:
            head = f"{esc(p['part_label'])} — {head}"
        toc.append('<details class="toc-part">')
        toc.append(f"<summary>{head}</summary><ul>")
        for it in p["items"]:
            toc.append(f'<li><a href="#{it["domid"]}">{esc(it["toc"])}</a></li>')
        toc.append("</ul></details>")
    toc.append("</details>")
    toc_html = "\n".join(toc)

    body = []
    for kind, p in parts:
        part_head = esc(p["title"])
        if p["part_label"] != single_label:
            part_head = f"{esc(p['part_label'])} — {part_head}"
        badge_cls = kind
        badge_label = p["part_label"]
        body.append('<section class="part">')
        if not single:
            body.append(
                f'<h2 class="part-title"><span class="badge {badge_cls}">{esc(badge_label)}</span>'
                f"{part_head}</h2>"
            )
        for it in p["items"]:
            tag = "h3" if it["level"] == 2 else "h4"
            noted = has_note_field(it, seed_notes, seed_pictures)
            cls = f"sec l{it['level']}" + ("" if noted else " bare")
            # Block notes (a comment button beside each paragraph, list item or table) are
            # created in the browser; the article carries the label they take.
            body.append(
                f'<article class="{cls}" id="{it["domid"]}" data-ref="{esc(it["key"])}" '
                f'data-label="{esc(it["label"])}" data-part="{part_head}">'
            )
            body.append(
                f'<{tag} class="sec-h"><span class="chip">{esc(it["chip"])}</span>'
                f'<span class="sec-title">{it["title_html"]}</span></{tag}>'
            )
            # A heading with no body of its own gets neither a body wrapper nor
            # a note field (see has_note_field): the field goes after the
            # content it is about, once per section.
            if it["body_html"]:
                body.append(f'<div class="sec-body">{it["body_html"]}</div>')
            if noted:
                body.append(
                    f'<div class="note" data-for="{it["domid"]}">'
                    f'<label class="note-head" for="n-{it["domid"]}">'
                    f'<span class="note-ico" aria-hidden="true">{page_core.BUBBLE_SVG}</span>'
                    f'<span class="note-label">Your note</span>'
                    f'<span class="note-ref">{esc(it["key"])}</span></label>'
                    f'<textarea class="note-ta" data-key="{esc(it["domid"])}" id="n-{it["domid"]}" '
                    f'data-label="{esc(it["label"])}" data-part="{part_head}" '
                    f'rows="1" placeholder="Add a note on this section…"></textarea>'
                    f"</div>"
                )
            body.append("</article>")
        body.append("</section>")
    body_html = "\n".join(body)

    page = HTML_TEMPLATE
    page = page.replace("__TITLE__", esc(title))
    source_sha = " ".join(p["source_sha256"] for _, p in parts if "source_sha256" in p)
    page = page.replace("__SOURCE_SHA__", source_sha)
    page = page.replace("__GEN_DATE__", gen_date)
    page = page.replace("__TOTAL__", str(total_notes))
    page = page.replace("__TOC__", toc_html)
    page = page.replace("__BODY__", body_html)
    page = page.replace("__SINCE_JS__", SINCE_JS)
    page = page.replace("__CSS__", page_core.css(font_css() + SINCE_CSS))
    page = page.replace("__DOC_LABEL__", esc(display_label(parts, title, single_label)))
    # The export lands in the reviewer's Downloads beside everything else they saved
    # that week, so its name says what it annotates the way the reader's does:
    # `yourproject-spec-v3-2026-10-12-1735-notes.md`, not a bare `spec-notes-…`.
    if export_stem is None:
        export_stem = f"{slug(title)}-{doc_slug}-v{doc_version(parts)}"
    page = page.replace(
        "__JS__",
        page_core.js(
            {
                "__LS_NS__": ls_ns,
                "__EXPORT_STEM__": export_stem,
                "__DOC_LABEL__": single_label,
                "__BAKED__": "true" if baked else "false",
                "__SOURCE_SHA__": source_sha,
                "__BUILT__": generation_time().astimezone(UTC).strftime("%Y-%m-%dT%H:%MZ"),
            }
        ),
    )
    if baked:
        page = page.replace("(annotatable)</title>", "(reviewed)</title>")
        page = page.replace("annotatable reader ·", "reviewed copy ·")
        page = page.replace(
            "<p>Read at your own pace and leave a note on any point you want to discuss.</p>",
            "<p>Reviewed copy: the notes returned on this revision, in place beside what "
            "they are about. Read-only.</p>",
        )
    # Pictures returned with the notes are data URLs: a rebuilt reader shows
    # them, and a reviewed copy keeps them beside the note they belong to.
    # Both values go in one pass: replacing one and then the other would scan
    # the first's text for the second's token, and a note that quotes the token
    # would be rewritten (and, with pictures, break the script).
    seeds = {
        "__SEED_NOTES__": json.dumps(seed_notes, ensure_ascii=False).replace("<", "\\u003c"),
        "__SEED_PICTURES__": json.dumps(seed_pictures or {}).replace("<", "\\u003c"),
        "__SINCE__": json.dumps(since, ensure_ascii=False).replace("<", "\\u003c"),
    }
    return re.sub("__SEED_NOTES__|__SEED_PICTURES__|__SINCE__", lambda m: seeds[m.group(0)], page)


# ---------------------------------------------------------------- Changes since a version
#
# `--since` marks what is new or changed against an earlier version of the document.
# The reader keys every paragraph, list item and table by a hash of its text (the
# block-note key, page-core.js `plain` + `hash`); the earlier version's hashes are
# embedded and the page marks each block whose hash is not among them. So the
# hashing here must match the script's exactly — reader_since_test.sh holds the two
# together by building a reader against its own source and expecting no marks.

_VOID = {"area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "wbr"}
_WS_RE = re.compile(r"[\s\ufeff]+")


class _Tree(HTMLParser):
    """A minimal element tree: enough for textContent and child order."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root: dict = {"tag": "#root", "kids": []}
        self.stack = [self.root]

    def handle_starttag(self, tag: str, attrs: list) -> None:
        node = {"tag": tag, "kids": []}
        self.stack[-1]["kids"].append(node)
        if tag not in _VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag: str, attrs: list) -> None:
        self.stack[-1]["kids"].append({"tag": tag, "kids": []})

    def handle_endtag(self, tag: str) -> None:
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i]["tag"] == tag:
                del self.stack[i:]
                return

    def handle_data(self, data: str) -> None:
        self.stack[-1]["kids"].append(data)


def _text(node: dict) -> str:
    """textContent with nested lists left out, as page-core.js `plain` does."""
    out = []
    for k in node["kids"]:
        if isinstance(k, str):
            out.append(k)
        elif k["tag"] not in ("ul", "ol"):
            out.append(_text(k))
    return "".join(out)


def _lis(node: dict) -> list[dict]:
    found = []
    for k in node["kids"]:
        if isinstance(k, dict):
            if k["tag"] == "li":
                found.append(k)
            found += _lis(k)
    return found


def text_hash(text: str) -> str:
    """page-core.js `hash`: djb2 over UTF-16 code units, base 36."""
    h = 5381
    data = text.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h = (h * 33 + int.from_bytes(data[i : i + 2], "little")) & 0xFFFFFFFF
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = ""
    while True:
        h, r = divmod(h, 36)
        out = digits[r] + out
        if not h:
            return out


def html_block_hashes(html: str) -> set[str]:
    """The hash of every block the reader would key in this section body."""
    tree = _Tree()
    tree.feed(html)
    tree.close()
    hashes = set()
    for el in tree.root["kids"]:
        if isinstance(el, str) or el["tag"] == "hr":
            continue
        for host in _lis(el) if el["tag"] in ("ul", "ol") else [el]:
            text = _WS_RE.sub(" ", _text(host)).strip()
            if text:
                hashes.add(text_hash(text))
    return hashes


def since_hashes(raw: str, where: str) -> list[str]:
    """Block and heading hashes of an earlier version of a document."""
    _h1, intro_md, sections = parse_doc(raw)
    hashes: set[str] = set()
    bodies = [("Preamble & scope", intro_md)] if intro_md.strip() else []
    if bodies:
        hashes.add(text_hash("Preamble & scope"))
    for sec in sections:
        m = NUM_RE.match(sec["heading"])
        hashes |= html_block_hashes(f"<p>{render_inline(m.group(2) if m else sec['heading'])}</p>")
        bodies.append((sec["heading"], sec["body_md"]))
    for heading, body in bodies:
        try:
            hashes |= html_block_hashes(render_md(body, f"{where} § {heading}"))
        except DrawspecError:
            hashes |= html_block_hashes(_md.convert(body))  # its diagrams then count as changed
    return sorted(hashes)


def read_since(spec: str, input_path: Path) -> tuple[str, str]:
    """(text, label) of the earlier version: a file, or a git revision of the input."""
    path = Path(spec)
    if path.is_file():
        return path.read_text(encoding="utf-8"), path.stem
    top = subprocess.run(
        ["git", "-C", str(input_path.parent), "rev-parse", "--show-toplevel"],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.strip()
    if top:
        rel = input_path.resolve().relative_to(Path(top).resolve()).as_posix()
        got = subprocess.run(
            ["git", "-C", top, "show", f"{spec}:{rel}"], capture_output=True, text=True, check=False
        )
        if got.returncode == 0:
            return got.stdout, spec
    raise FileNotFoundError(f"--since {spec}: not a file, nor a git revision holding {input_path}")


# ---------------------------------------------------------------- Markdown build


def build_markdown(
    parts: list[tuple[str, dict]],
    title: str,
    gen_date: str,
    seed_notes: dict | None = None,
    single_label: str = "Specification",
) -> str:
    """Render the annotated Markdown edition: the document, with a note slot per section.

    The counterpart to the HTML reader, for a reviewer who would rather annotate
    in an editor than a browser. A heading with no body of its own gets no slot,
    the same rule the HTML follows. `seed_notes` re-seeds slots from a previous
    export, keyed by DOM id, so a rebuilt reader does not discard the notes
    someone already wrote against an earlier revision.
    """
    seed_notes = seed_notes or {}
    out = [f"# {title} — {single_label} (annotated edition)", ""]
    out.append(
        f"> Generated {gen_date}. This is the document with a **note slot** after every "
        "section that has text of its own. Read it in any Markdown app. To annotate, replace the `_(your notes…)_` "
        "placeholder under any section. When done, send the file back — notes are acted on."
    )
    out += ["", "---", ""]
    for _, p in parts:
        title_line = (
            f"# {p['part_label']} — {p['title']}"
            if p["part_label"] != single_label
            else f"# {p['title']}"
        )
        out.append(title_line)
        out.append("")
        for it in p["items"]:
            hashes = "##" if it["level"] == 2 else "###"
            out.append(f"{hashes} {it['label']}")
            out.append("")
            if not has_note_field(it, seed_notes):
                continue
            out.append(it["raw_body"])
            out.append("")
            # A section whose body ends in a blockquote would sit one blank line
            # above the note blockquote, which markdownlint reads as one quote
            # broken in half (MD028) rather than two. An HTML comment separates
            # them for the linter and renders as nothing.
            out.append("<!-- -->")
            out.append("")
            out.append(f"> **✎ Notes** · `{it['key']}`")
            note_text = seed_notes.get(it["domid"], "").strip()
            if note_text:
                for line in note_text.split("\n"):
                    out.append(f"> {line}")
            else:
                out.append("> _(your notes here — replace this line)_")
            for _key, quote, note in block_notes(seed_notes, it["domid"]):
                out.append(">")
                out.append(f"> ¶ _“{quote}”_" if quote else "> ¶ _(text changed since this note)_")
                for line in note.split("\n"):
                    out.append(f"> {line}")
            out.append("")
        out.append("")
    # Block notes whose section is gone (heading renamed or removed) — the reader
    # shows them under "Unplaced notes"; so does this edition.
    known = {it["domid"] for _, p in parts for it in p["items"]}
    lost = sorted(
        {k.split("~")[0] for k in seed_notes if "~" in k and k.split("~")[0] not in known}
    )
    rows = [row for domid in lost for row in block_notes(seed_notes, domid)]
    if rows:
        out += ["## Unplaced notes — their section changed", "", "> **✎ Notes** · `unplaced`"]
        for _key, quote, note in rows:
            out.append(">")
            out.append(f"> ¶ _“{quote}”_" if quote else "> ¶ _(text changed since this note)_")
            for line in note.split("\n"):
                out.append(f"> {line}")
        out.append("")
    return "\n".join(out)


def block_notes(
    notes: dict, domid: str, pictures: dict[str, list[str]] | None = None
) -> list[tuple[str, str, str]]:
    """(key, quoted anchor, note) for the block notes of one section, in key order.

    A block note's key is `<domid>~<hash of the block's text>`; its anchor text
    travels beside it as `<key>~q`, so the export still says which paragraph a
    note is about after the paragraph itself changed.
    """
    rows = []
    for key, note in notes.items():
        if not key.startswith(domid + "~") or key.endswith("~q"):
            continue
        if not note.strip() and not (pictures and pictures.get(key)):
            continue
        rows.append((key, notes.get(key + "~q", "").strip(), note.strip()))
    return sorted(rows)


# ---------------------------------------------------------------- GitHub Markdown copy

# The reader and the reviewed copy are HTML, which GitHub shows as source, with
# every picture base64 inside the page. So each run also writes a Markdown copy
# GitHub renders at its link: the document, its pictures as files beside it, and
# every note as an alert under the section it is about. The HTML stays the tool;
# the `.md` is the link to give out.
MD_IMAGE_RE = re.compile(r"(!\[[^\]]*\]\()(<[^>]+>|[^)\s]+)((?:\s+\"[^\"]*\")?\))")
REMOTE_RE = re.compile(r"^(?:[a-z][a-z0-9+.-]*:|//|#)", re.I)
RASTER_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}
PICTURE_WIDTH = 1400
PICTURE_QUALITY = 82


# What `Pictures._name` can produce: `NN-<label><ext>`, whatever the source extension
# was (a linked .avif is copied as it is). Matching the shape, not an extension list,
# keeps a copy of any format prunable.
GENERATED_PICTURE_RE = re.compile(r"^\d{2,}-.+\.[^./]+$")


class Pictures:
    """Writes each picture once into `<stem>-img/` and hands back its relative path.

    Raster images are downscaled to `width` and saved as JPEG when Pillow is
    importable — a 35-screen record is a few MB instead of tens; without it they
    are copied as they are. SVG and anything else is copied unchanged.
    """

    def __init__(self, img_dir: Path, width: int, quality: int) -> None:
        self.dir, self.width, self.quality = img_dir, width, quality
        self.written: set[str] = set()
        self.sources: set[Path] = set()  # inputs this run reads; prune must never delete them
        self.done: dict[Path, str] = {}
        self.count = 0
        self.warned = False

    def _name(self, label: str, ext: str) -> Path:
        self.dir.mkdir(parents=True, exist_ok=True)
        while True:
            self.count += 1
            base = f"{self.count:02d}-{slug(label)[:48].rstrip('-')}"
            out = self.dir / f"{base}{ext}"
            # An input picture (a --notes picture or a document picture already
            # read) sitting under the name this output would take is never written over.
            if out.resolve() not in self.sources:
                break
        self.written.add(f"{base}{ext}")
        return out

    def prune(self) -> None:
        """Delete files this copy generated earlier and no longer links.

        A re-bake after a screenshot was redacted must not leave the old file
        beside the new Markdown, where `git add` would commit it. Only names this
        class generates (`NN-<label>.<ext>`) in this copy's own directory
        are touched, and only those not written by this run.
        """
        if not self.dir.is_dir():
            return
        for f in self.dir.iterdir():
            if (
                f.is_file()
                and f.name not in self.written
                and f.resolve() not in self.sources
                and GENERATED_PICTURE_RE.match(f.name)
            ):
                f.unlink()
        with contextlib.suppress(OSError):  # still holds something that is not ours
            self.dir.rmdir()

    def rel(self, f: Path) -> str:
        return f"{self.dir.name}/{f.name}"

    def svg(self, svg: str, label: str) -> str:
        out = self._name(label, ".svg")
        out.write_text(svg if svg.endswith("\n") else svg + "\n", encoding="utf-8")
        return self.rel(out)

    def data(self, url: str, label: str) -> str | None:
        """A note's picture (a data URL, already downscaled by the reader) as a file."""
        m = re.match(r"data:image/([a-z0-9.+-]+);base64,(.*)$", url, re.I | re.S)
        if not m:
            return None
        ext = "." + m.group(1).lower().replace("jpeg", "jpg")
        if ext not in PICTURE_MIME:
            return None
        out = self._name(label, ext)
        out.write_bytes(base64.b64decode(m.group(2)))
        return self.rel(out)

    def file(self, src: Path, label: str) -> str:
        key = src.resolve()
        self.sources.add(key)
        if key in self.done:
            return self.done[key]
        ext = src.suffix.lower()
        out = None
        if ext in RASTER_EXTS:
            try:
                from PIL import Image  # type: ignore[import-not-found]
            except ImportError:
                if not self.warned:
                    print(
                        "⚠  Pillow not installed: pictures copied at full size "
                        "(run with `--with pillow` to downscale them)",
                        file=sys.stderr,
                    )
                    self.warned = True
            else:
                with Image.open(src) as im:
                    # An animated WebP is copied as it is: a JPEG would keep one frame.
                    if not getattr(im, "is_animated", False):
                        out = self._name(label, ".jpg")
                        self._jpeg(im, out)
        if out is None:
            out = self._name(label, ext)
            shutil.copyfile(src, out)
        self.done[key] = self.rel(out)
        return self.done[key]

    def _jpeg(self, im: Any, out: Path) -> None:
        from PIL import Image

        if im.width > self.width:
            size = (self.width, round(im.height * self.width / im.width))
            im = im.resize(size, Image.Resampling.LANCZOS)
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            flat = Image.new("RGB", im.size, "white")
            flat.paste(im, mask=im.getchannel("A"))
            im = flat
        im.convert("RGB").save(out, "JPEG", quality=self.quality, optimize=True)


FENCE_RE = re.compile(
    r"^ {0,3}(`{3,}(?!.*`)|~{3,})"
)  # a backtick fence's info string has no backtick
CODE_SPAN_RE = re.compile(
    r"(?<![`\\])(?:\\\\)*(`+)(?!`).*?(?<!`)\1(?!`)", re.S
)  # opener not escaped (backslash parity)
BLOCK_START_RE = re.compile(
    r"^(?:[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]|[ \t]{0,3}(?:>|#{1,6}(?:[ \t]|$)|\||~{3,}|`{3,}"
    r"|<(?:!--|[?!]|/?(?:address|article|aside|blockquote|body|center|dd|details|div|dl|dt"
    r"|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|html|li|main|nav|ol|p|pre"
    r"|script|section|style|summary|table|tbody|td|textarea|th|thead|tr|ul)(?:[ \t/>]|$))))"
)  # lines that interrupt a paragraph: list item, quote, ATX heading, table row, fence, HTML block
SETEXT_RE = re.compile(r"^ {0,3}(?:=+|-+)[ \t]*$")  # underline: the heading ends here
TABLE_DELIM_RE = re.compile(r"^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$")
REF_IMAGE_RE = re.compile(r"!\[([^\]]*)\](?:\[([^\]]*)\])?(?!\()")
REF_DEF_RE = re.compile(r"^( {0,3}\[)([^\]]+)(\]:[ \t]*)(<[^>]+>|\S+)", re.M)


def _prose_chunks(text: str) -> list[tuple[str, bool]]:
    """Split Markdown into (chunk, is_code) pieces: fenced blocks are code, the rest is prose."""
    out: list[tuple[str, bool]] = []
    cur: list[str] = []
    fence = ""
    for line in text.splitlines(keepends=True):
        m = FENCE_RE.match(line)
        if not fence and m:
            if cur:
                out.append(("".join(cur), False))
            cur, fence = [line], m.group(1)
        elif (
            fence
            and m
            and m.group(1)[0] == fence[0]
            and len(m.group(1)) >= len(fence)
            and not line.strip().strip(fence[0])
        ):
            cur.append(line)
            out.append(("".join(cur), True))
            cur, fence = [], ""
        else:
            cur.append(line)
    if cur:
        out.append(("".join(cur), bool(fence)))  # an unclosed fence runs to the end
    return out


def _blocks(text: str) -> list[str]:
    """Split a prose chunk into blocks a code span cannot cross: blank lines, setext
    underlines and every line that starts a list item, quote, heading, table row,
    fence or HTML block end the block before it (a table's header row, found only at
    its delimiter row, is moved into a block of its own)."""
    out: list[list[str]] = [[]]
    table = False
    for line in text.splitlines(keepends=True):
        bare = line.strip()
        if not bare:
            out[-1].append(line)
            out.append([])
            table = False
            continue
        if "|" in line and TABLE_DELIM_RE.match(line) and not table and out[-1]:
            head = out[-1].pop()
            out += [[head], []]
            table = True
        elif table and "|" not in line:
            table = False
        if BLOCK_START_RE.match(line) or table:
            out.append([])
        out[-1].append(line)
        if SETEXT_RE.match(line):
            out.append([])
    return ["".join(b) for b in out]


def _outside_code_spans(text: str, fn: Callable[[str], str]) -> str:
    """`fn` over the parts of a prose chunk that are not inline code spans (found per block)."""
    spans, off = [], 0
    for block in _blocks(text):
        spans += [(off + m.start(), off + m.end()) for m in CODE_SPAN_RE.finditer(block)]
        off += len(block)
    parts, pos = [], 0
    for lo, hi in spans:
        parts += [fn(text[pos:lo]), text[lo:hi]]
        pos = hi
    return "".join(parts) + fn(text[pos:])


def local_picture_sources(it: dict) -> set[Path]:
    """Resolved paths of the local pictures a section links: inline, HTML and
    reference-style (any local definition and code examples included, which only
    ever reserves a name more)."""
    text, _ = extract_drawspec(it.get("raw_body", ""))
    base: Path = it.get("base", Path.cwd())
    out = set()
    links = [m.group(2) for m in [*MD_IMAGE_RE.finditer(text), *IMG_SRC_RE.finditer(text)]]
    links += [m.group(4) for m in REF_DEF_RE.finditer(text)]  # `[ref]: path` definitions
    for src in links:
        src = src.strip("<>")
        f = base / src.replace("%20", " ")
        if not REMOTE_RE.match(src) and f.is_file():
            out.add(f.resolve())
    return out


def github_body(it: dict, pics: Pictures) -> str:
    """A section's Markdown with drawspec fences and local pictures swapped for files."""
    text, diagrams = extract_drawspec(it["raw_body"])
    base: Path = it.get("base", Path.cwd())

    def local(src: str) -> str | None:
        src = src.strip("<>")
        if REMOTE_RE.match(src):
            return None
        f = base / src.replace("%20", " ")
        return pics.file(f, it["label"]) if f.is_file() else None

    def md_img(m: re.Match[str]) -> str:
        new = local(m.group(2))
        if new and Path(new).suffix.lower() in VIDEO_EXTS:
            # GitHub plays no video from a Markdown picture: link the clip instead.
            return f"[▶ {m.group(1)[2:-2] or 'clip'}]({new})"
        return f"{m.group(1)}{new}{m.group(3)}" if new else m.group(0)

    def html_img(m: re.Match[str]) -> str:
        new = local(m.group(2))
        return f"{m.group(1)}{new}{m.group(3)}" if new else m.group(0)

    def images(seg: str) -> str:
        return IMG_SRC_RE.sub(html_img, MD_IMAGE_RE.sub(md_img, seg))

    # Pictures, never code: a literal `![x](a.png)` in a fence or a span is an example.
    # Reference-style pictures (`![alt][ref]`) are rewritten at their `[ref]: path` definition.
    wanted: set[str] = set()

    def note_refs(seg: str) -> str:
        for m in REF_IMAGE_RE.finditer(seg):
            wanted.add(" ".join((m.group(2) or m.group(1)).split()).casefold())
        return seg

    def ref_defs(chunk: str) -> str:
        def swap(m: re.Match[str]) -> str:
            if " ".join(m.group(2).split()).casefold() not in wanted:
                return m.group(0)
            new = local(m.group(4))
            return f"{m.group(1)}{m.group(2)}{m.group(3)}{new}" if new else m.group(0)

        return REF_DEF_RE.sub(swap, chunk)

    chunks = _prose_chunks(text)
    for chunk, is_code in chunks:
        if not is_code:
            _outside_code_spans(chunk, note_refs)
    text = "".join(
        c if is_code else _outside_code_spans(c, lambda seg: images(ref_defs(seg)))
        for c, is_code in chunks
    )
    # After the pictures, so a diagram's own file is not taken for one of them.
    for (token, _), svg in zip(diagrams, it.get("svgs", []), strict=False):
        text = text.replace(token, f"![diagram]({pics.svg(svg, it['label'] + ' diagram')})")
    return text


def note_alert(label: str, quote: str | None, text: str, pictures: list[str] | None = None) -> str:
    """One note as a GitHub alert; an anchored note says which passage it is on."""
    if quote is None:
        head = f"**Review note** · {label}"
    elif quote:
        head = f"**Review note** on _“{' '.join(quote.split())}”_"
    else:
        head = f"**Review note** · {label} _(its passage changed since)_"
    lines = ["[!NOTE]", head, ""]
    if text.strip():
        lines += [ln.rstrip() for ln in text.strip().split("\n")]
    for i, rel in enumerate(pictures or [], 1):
        lines += ([""] if len(lines) > 3 else []) + [f"![note picture {i}]({rel})"]
    return "\n".join(("> " + ln).rstrip() for ln in lines)


def section_notes(
    notes: dict, domid: str, pictures: dict[str, list[str]] | None = None
) -> list[tuple[str, str | None, str]]:
    """(key, quote or None for the section note, text), the section note first.

    A note holding only pictures counts, so its pictures are not dropped.
    """
    pictures = pictures or {}
    rows: list[tuple[str, str | None, str]] = []
    if notes.get(domid, "").strip() or pictures.get(domid):
        rows.append((domid, None, notes.get(domid, "")))
    rows += [(key, quote, note) for key, quote, note in block_notes(notes, domid, pictures)]
    return rows


def build_github_markdown(
    parts: list[tuple[str, dict]],
    title: str,
    gen_date: str,
    notes: dict,
    single_label: str,
    html_name: str,
    pics: Pictures,
    reviewed: bool,
    note_pictures: dict[str, list[str]] | None = None,
) -> tuple[str, int]:
    """The Markdown copy GitHub renders; returns (text, notes placed)."""
    note_pictures = note_pictures or {}
    known = {it["domid"] for _, p in parts for it in p["items"]}
    placed = sum(len(section_notes(notes, d, note_pictures)) for d in known)

    def alert(label: str, key: str, quote: str | None, text: str) -> str:
        files = [pics.data(src, f"{label} note") for src in note_pictures.get(key, [])]
        return note_alert(label, quote, text, [f for f in files if f])

    if reviewed:
        lead = (
            f"> Reviewed copy of the {single_label.lower()}: the document as reviewed, with {placed} "
            f"note{'' if placed == 1 else 's'} under the sections they are about. "
        )
    else:
        lead = f"> Readable copy of the {single_label.lower()}: the document and its pictures. "
    out = [
        f"# {title} — {single_label}",
        "",
        lead + f"Generated {gen_date}. The annotatable version is [`{html_name}`]({html_name}).",
        "",
    ]
    single = len(parts) == 1
    for _, p in parts:
        if not single:
            head = (
                p["title"]
                if p["part_label"] == single_label
                else f"{p['part_label']} — {p['title']}"
            )
            out += [f"## {head}", ""]
        for it in p["items"]:
            depth = (2 if it["level"] == 2 else 3) + (0 if single else 1)
            out += [f"{'#' * depth} {it['label']}", ""]
            body = github_body(it, pics).strip()
            if body:
                out += [body, ""]
            for key, quote, text in section_notes(notes, it["domid"], note_pictures):
                out += [alert(it["label"], key, quote, text), ""]
    lost = sorted({k.split("~")[0] for k in notes if not k.endswith("~q")} - known)
    rows = [(d, *row) for d in lost for row in section_notes(notes, d, note_pictures)]
    if rows:
        out += ["## Unplaced notes — their section changed", ""]
        out += [alert(d, k, q, t) + "\n" for d, k, q, t in rows]
    return "\n".join(out).rstrip() + "\n", placed


# ---------------------------------------------------------------- HTML template
# The CSS and the note script are the shared page core (page-core.css / .js).

# The document face, embedded: the reader is one offline file, so a face that is not
# on the reader's device must travel inside it. Source Serif 4 (SIL OFL, fonts/OFL.md),
# Latin subset, variable weight 300-700, about 140 KB as data URLs; anything outside
# the subset falls back to the next face in --serif.
FONT_DIR = Path(__file__).resolve().parent / "fonts"
BODY_WEIGHT = 360  # a shade under regular: 400 read heavy at desktop size


def font_css() -> str:
    faces = []
    for style, name in (("normal", "roman"), ("italic", "italic")):
        f = FONT_DIR / f"source-serif-4-{name}.woff2"
        if f.is_file():
            data = base64.b64encode(f.read_bytes()).decode("ascii")
            faces.append(
                f'@font-face{{font-family:"Source Serif 4";font-style:{style};font-weight:300 700;'
                f"font-display:swap;src:url(data:font/woff2;base64,{data}) format('woff2')}}"
            )
    return "\n".join(faces) + f"\n.sec-body{{font-weight:{BODY_WEIGHT}}}\n"


# Changed since an earlier version (`--since`): a thin bar in the left margin of each
# new or changed paragraph, item or table (a dot read as a second bullet beside list
# items), a word on its heading and in the contents. One colour, nothing in the text
# itself. Reader-only, so not in the core.
SINCE_CSS = """
.sec-body video.clip{display:block;max-width:100%;height:auto;margin:12px auto;border-radius:6px}
.sec-body .chg::before{content:"";position:absolute;left:-14px;top:.3em;bottom:.3em;width:3px;
  border-radius:2px;background:var(--accent);opacity:.55}
.sec-body li.chg::before{left:calc(-1.35em - 14px)}
.sec-body li li.chg::before{left:calc(-2.7em - 14px)}
.sec-body li li li.chg::before{left:calc(-4.05em - 14px)}
.sec-new>.sec-h::after,.sec-chg>.sec-h::after{font:700 10px/1 var(--sans);text-transform:uppercase;
  letter-spacing:.08em;color:var(--accent);border:1px solid currentColor;border-radius:5px;
  padding:3px 5px;margin-left:10px;vertical-align:middle;opacity:.8}
.sec-new>.sec-h::after{content:"new"}
.sec-chg>.sec-h::after{content:"updated"}
.toc-chg::after{content:" · changed";color:var(--accent);font-size:.85em}
.chg-dot{color:var(--accent)}
"""

# Runs after the core script has keyed every block (`data-bkey` = section id ~ text
# hash); a block whose hash the earlier version lacks is marked. `hash` is the
# core's, repeated: the heading has no key of its own.
SINCE_JS = r"""(function(){
  if(!SPEC_SINCE)return;var S={},n=0;SPEC_SINCE.hashes.forEach(function(x){S[x]=1;});
  function hash(s){var h=5381;for(var i=0;i<s.length;i++){h=((h<<5)+h+s.charCodeAt(i))|0;}return (h>>>0).toString(36);}
  Array.prototype.forEach.call(document.querySelectorAll('article.sec'),function(art){
    var st=art.querySelector('.sec-title'),cls='';
    if(st&&!S[hash(st.textContent.replace(/\s+/g,' ').trim())])cls='sec-new';
    Array.prototype.forEach.call(art.querySelectorAll('.bn-host'),function(el){
      if(el.closest('article.sec')!==art||S[el.dataset.bkey.split('~')[1].split('-')[0]])return;
      el.classList.add('chg');cls=cls||'sec-chg';});
    if(!cls)return;art.classList.add(cls);n++;
    var a=document.querySelector('.toc a[href="#'+art.id+'"]');if(a)a.classList.add('toc-chg');});
  var sb=document.querySelector('.statusbar .wrap');if(!sb)return;
  var m=document.createElement('span');m.className='chg-legend';m.innerHTML=' · <span class="chg-dot">▎</span>';
  m.appendChild(document.createTextNode(n?n+' section'+(n===1?'':'s')+' new or changed since '+SPEC_SINCE.label
    :'nothing changed since '+SPEC_SINCE.label));sb.insertBefore(m,sb.querySelector('.hint'));
})();"""

HTML_TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="arsenal-source-sha256" content="__SOURCE_SHA__">
<title>__TITLE__ — __DOC_LABEL__ (annotatable)</title>
<style>__CSS__</style>
</head>
<body>
<div class="topbar">
  <div class="wrap">
    <div class="brand">__TITLE__ — __DOC_LABEL__<small>annotatable reader · __GEN_DATE__</small></div>
    <span class="savestate ok" id="savestate">✓ Auto-saving</span>
    <button class="btn" id="btn-import">Import</button>
    <button class="btn primary" id="btn-export">Save / Export</button>
  </div>
</div>
<div class="statusbar"><div class="wrap"><span class="count" id="count">0 / __TOTAL__ notes</span><span class="hint"> · notes save automatically; <strong>Save / Export</strong> keeps a file you can send back</span></div></div>
<div id="warnbar"><div class="wrap"><strong>Heads up —</strong> this browser isn't storing your notes automatically (private/incognito mode or restricted file view). Tap <strong>Save / Export</strong> regularly.</div></div>

<div class="wrap">
  <div class="hero">
    <h1>__TITLE__ — __DOC_LABEL__</h1>
    <p>Read at your own pace and leave a note on any point you want to discuss.</p>
  </div>
  <details class="help">
    <summary>How to annotate (tap)</summary>
    <ul>
      <li>Tap the note field under any section and type. Each note is tagged so your feedback maps to an exact point.</li>
      <li>Tap the speech bubble at the right of any paragraph, list item or table to note on that exact spot — the box opens right below it, with the text still in view.</li>
      <li><strong>Notes save automatically</strong> in this browser as you type.</li>
      <li><strong>Save / Export</strong> downloads a Markdown file of your notes — the copy to send back. Tap whenever you pause, especially on a phone.</li>
      <li>To add a picture to a note, paste it into the field (Ctrl+V or ⌘V) or drop a picture file on it. It shows under the field: tap it to enlarge, × to remove. With pictures, <strong>Save / Export</strong> downloads a .zip.</li>
      <li><strong>Import</strong> reloads notes from a file you exported earlier (after clearing the browser, switching devices, or opening a newer copy of this document) — the .md, or the .zip when it has pictures.</li>
    </ul>
  </details>
  __TOC__
  __BODY__
</div>

<input type="file" id="file-import" class="hidden-input" accept=".md,.markdown,.json,.zip,text/markdown,application/json,application/zip,image/*" multiple>

<div class="modal" id="modal">
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <h3 id="modal-title">Your notes</h3>
    <p id="modal-p">Downloaded as a Markdown file. You can also copy the text below and paste it back.</p>
    <textarea id="modal-ta" readonly></textarea>
    <div class="modal-actions">
      <button class="btn primary" id="modal-copy">Copy</button>
      <button class="btn" id="modal-dl">Download again</button>
      <button class="btn" id="modal-close">Close</button>
    </div>
  </div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite" aria-atomic="true"></div>
<script>var SPEC_SEED_NOTES=__SEED_NOTES__;var SPEC_SEED_PICTURES=__SEED_PICTURES__;</script>
<script>__JS__</script>
<script>var SPEC_SINCE=__SINCE__;__SINCE_JS__</script>
</body>
</html>
"""


# ---------------------------------------------------------------- Entry point


def main() -> int:
    try:
        return _main()
    except DrawspecError as exc:
        # Before anything is written: a reader missing its diagram, or showing a
        # broken one, is not a reader to hand over.
        print(f"✗ {exc}", file=sys.stderr)
        return 1


def _main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--input", metavar="FILE", help="single spec or plan Markdown file")
    parser.add_argument(
        "--input-dir", metavar="DIR", help="directory containing workspace subdirs with spec.md"
    )
    parser.add_argument(
        "--notes",
        metavar="FILE",
        help="returned export to seed notes from (default: <output-dir>/notes.json)",
    )
    parser.add_argument(
        "--output-dir", metavar="DIR", help="where to write the reader and annotated Markdown"
    )
    parser.add_argument(
        "--output",
        metavar="FILE",
        help="explicit HTML reader path, overriding the generated name; the annotated "
        "Markdown is written beside it as <stem>-annotated.md",
    )
    parser.add_argument(
        "--bake",
        action="store_true",
        help="with --notes: write only <name>-reviewed.html, the notes shown read-only "
        "in place — the reviewed copy committed beside the export",
    )
    parser.add_argument(
        "--no-markdown",
        action="store_true",
        help="skip the GitHub-readable copy (<name>-reader.md / -reviewed.md + <name>-img/)",
    )
    parser.add_argument(
        "--picture-width",
        type=int,
        default=PICTURE_WIDTH,
        metavar="PX",
        help=f"widest picture in the Markdown copy (default {PICTURE_WIDTH}; needs Pillow)",
    )
    parser.add_argument(
        "--picture-quality",
        type=int,
        default=PICTURE_QUALITY,
        metavar="Q",
        help=f"JPEG quality of those pictures (default {PICTURE_QUALITY})",
    )
    parser.add_argument(
        "--name", metavar="TEXT", help="project name for the reader title (default: git repo name)"
    )
    parser.add_argument(
        "--since",
        metavar="FILE|REV",
        help="with --input: mark what is new or changed against an earlier version — "
        "its file, or a git revision of the input (e.g. HEAD, main)",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="print the written paths as one JSON object on stdout "
        '({"html", "annotated", "markdown"}), so a wrapper need not guess the generated names',
    )
    args = parser.parse_args()
    if args.bake and not args.notes:
        print("✗ --bake needs --notes <the returned export>", file=sys.stderr)
        return 2

    cwd = Path.cwd()
    single_label, doc_slug = DEFAULT_DOC_KIND[1], DEFAULT_DOC_KIND[2]
    out_base = ""
    ns_key = ""

    if args.input:
        spec_path = Path(args.input)
        if not spec_path.is_file():
            print(f"✗ {spec_path} not found", file=sys.stderr)
            return 2
        parts = collect_parts_single(spec_path)
        _, single_label, doc_slug = doc_kind(spec_path.stem)
        # A document that is not the canonical spec or plan names its own output:
        # two design files in one `docs/**/specs/` folder would otherwise share
        # one `spec-reader.html`, and each regeneration would stale the other.
        if spec_path.stem.lower() not in CANONICAL_STEMS:
            out_base = spec_path.stem
        # Workspace specs are all `spec.md`: without the workspace in the key,
        # one workspace's notes came up in another's reader.
        ws_name = spec_path.resolve().parent.name
        ns_key = out_base or (
            f"{slug(ws_name)}-{doc_slug}" if ws_name not in ("status", cwd.resolve().name) else ""
        )
        default_out = spec_path.parent
    elif args.input_dir:
        ws_dir = Path(args.input_dir)
        if not ws_dir.is_dir():
            print(f"✗ {ws_dir} is not a directory", file=sys.stderr)
            return 2
        parts = collect_parts_workspace(ws_dir)
        if not parts:
            print(f"✗ no workspace spec.md files found under {ws_dir}", file=sys.stderr)
            return 1
        default_out = cwd / "docs" / "spec-reader"
    else:
        mode, parts = auto_discover(cwd)
        default_out = (cwd / "docs" / "spec-reader") if mode == "workspace" else (cwd / "status")

    if args.output:
        html_file = Path(args.output)
        out_dir = html_file.parent
    else:
        out_dir = Path(args.output_dir) if args.output_dir else default_out
    out_dir.mkdir(parents=True, exist_ok=True)

    title = args.name or infer_title(cwd)
    now = generation_time()
    gen_date = now.date().isoformat()
    gen_stamp = now.strftime("%Y-%m-%d-%H%M")

    # `<repo>-<doc>-v<N>-<YYYY-MM-DD-HHMM>-reader.html`: a reader that says what it is from a
    # Downloads folder or a chat attachment, and an export named the same way.
    # The doc is the kind for the canonical spec/plan and the stem otherwise, so
    # two design docs sharing a folder still get separate readers.
    repo = repo_name(cwd)
    doc = out_base or doc_slug
    version = doc_version(parts)
    stem = output_stem(repo, doc, version, gen_stamp)
    export_stem = stem[: -len(gen_stamp) - 1]
    if args.output:
        base = html_file.name.removesuffix(".html").removesuffix("-reader")
        md_file = out_dir / f"{base}-annotated.md"
    else:
        # Settled here, before the overwrite check below: a baked run writes
        # `-reviewed.html`, so its GitHub copy is `-reviewed.md`, not `-reader.md`.
        html_file = out_dir / f"{stem}-{'reviewed' if args.bake else 'reader'}.html"
        md_file = out_dir / f"{stem}-annotated.md"

    notes_path = Path(args.notes) if args.notes else out_dir / "notes.json"
    # The GitHub copy is `<html stem>.md`. Resolve it before any write: it must
    # not be the input document or the notes file (`--input x.md --output x.html`).
    if not args.no_markdown:
        copy_path = html_file.with_suffix(".md").resolve()
        taken = {notes_path.resolve()}
        # Every source the run read, whichever mode found it.
        if args.input:
            taken.add(Path(args.input).resolve())
        elif args.input_dir:
            taken.update(p.resolve() for p in Path(args.input_dir).glob("*/spec.md"))
        else:
            taken.add((cwd / "status" / "specification.md").resolve())
            for root in ("arsenal", "claude-arsenal"):
                taken.update(p.resolve() for p in (cwd / root / "project").glob("*/spec.md"))
        if copy_path in taken:
            print(
                f"✗ the GitHub copy {copy_path} is also an input or the notes file — "
                "refusing to overwrite it. Name the output differently or pass --no-markdown.",
                file=sys.stderr,
            )
            return 2
    if not args.no_markdown:
        clash = image_dir_collision(html_file, args.bake)
        if clash:
            print(
                f"✗ {html_file.name} and {clash.name} both map to "
                f"{image_dir_for(html_file, args.bake).name}/, so one run would prune the "
                "other's pictures. Name the output so the two stems differ, or pass --no-markdown.",
                file=sys.stderr,
            )
            return 2
    seed_notes: dict = {}
    seed_pictures: dict[str, list[str]] = {}

    if notes_path.exists():
        try:
            loaded = read_notes(notes_path)
        except (ValueError, OSError) as exc:
            print(f"⚠  could not read {notes_path}: {exc}", file=sys.stderr)
            # Continuing unseeded is right for a stray notes.json — the reader
            # is still worth writing. It is not right when the unreadable file
            # is one this run is about to write: the notes are then replaced by
            # a fresh empty reader, and the warning scrolls past above the ✓
            # that says it worked.
            if notes_path.resolve() in {html_file.resolve(), md_file.resolve()}:
                print(
                    f"✗ {notes_path} is also this run's output — refusing to overwrite "
                    "notes that could not be read. Fix the file, or point --notes at "
                    "the export the page produced.",
                    file=sys.stderr,
                )
                return 2
        else:
            seed_notes = loaded
            args.note_picture_sources = set()
            seed_pictures, missing = read_note_pictures(notes_path, args.note_picture_sources)
            for rel in missing:
                print(
                    f"⚠  picture {rel} named by {notes_path} was not found or could not be read",
                    file=sys.stderr,
                )
            # An export names the page that wrote it. Another document's notes would
            # land under whatever headings share their ids; a revision apart is the
            # normal re-seed, so only the repo and document are compared.
            m = DOC_LINE_RE.search(notes_text(notes_path))
            if m and VERSION_RE.sub("", m.group(1)) != VERSION_RE.sub("", export_stem):
                print(
                    f"✗ {notes_path} holds notes for {m.group(1)}, not {export_stem}",
                    file=sys.stderr,
                )
                return 2
            n_pics = sum(len(v) for v in seed_pictures.values())
            print(
                f"ℹ  seeding from {notes_path} ({len(seed_notes)} notes"
                + (f", {n_pics} picture(s)" if n_pics else "")
                + ")",
                file=sys.stderr,
            )
    elif args.notes:
        print(f"✗ {notes_path} does not exist", file=sys.stderr)
        return 2

    if args.bake:
        for key, text in seed_notes.items():
            for hit in sorted(set(PERSONAL_RE.findall(text))):
                print(f"⚠  note {key} holds {hit!r}: redact it before committing", file=sys.stderr)
        html_file.write_text(
            build_html(
                parts,
                title,
                gen_date,
                seed_notes,
                single_label,
                doc_slug,
                ns_key=ns_key or out_base or None,
                export_stem=export_stem,
                baked=True,
                seed_pictures=seed_pictures,
            ),
            encoding="utf-8",
        )
        print(
            f"✓ reviewed copy, {sum(1 for v in seed_notes.values() if v.strip())} note(s)",
            file=sys.stderr,
        )
        print(f"  {html_file}", file=sys.stderr)
        if not args.no_markdown:
            pics = seed_pictures
            write_copy(
                parts, title, gen_date, seed_notes, single_label, html_file, args, True, pics
            )
        _print_paths(args, html_file, None)
        return 0

    since = None
    if args.since:
        if not args.input:
            print("✗ --since works with --input (one document)", file=sys.stderr)
            return 2
        try:
            prev_raw, prev_label = read_since(args.since, Path(args.input))
        except FileNotFoundError as e:
            print(f"✗ {e}", file=sys.stderr)
            return 2
        since = {"label": prev_label, "hashes": since_hashes(prev_raw, prev_label)}
    html_out = build_html(
        parts,
        title,
        gen_date,
        seed_notes,
        single_label,
        doc_slug,
        ns_key=ns_key or out_base or None,
        export_stem=export_stem,
        seed_pictures=seed_pictures,
        since=since,
    )
    md_out = build_markdown(parts, title, gen_date, seed_notes, single_label)

    html_file.write_text(html_out, encoding="utf-8")
    md_file.write_text(md_out, encoding="utf-8")
    if not args.output:
        keep = {html_file, md_file, notes_path, html_file.with_suffix(".md")}
        remove_superseded(
            superseded(out_dir, f"{slug(repo)}-{slug(doc)}", doc, keep),
            getattr(args, "note_picture_sources", None),
        )

    n_parts = len(parts)
    n_secs = sum(len(p["items"]) for _, p in parts)
    n_notes = sum(
        has_note_field(it, seed_notes, seed_pictures) for _, p in parts for it in p["items"]
    )
    print(f"✓ {n_parts} part(s), {n_secs} section(s), {n_notes} note field(s)", file=sys.stderr)
    print(f"  {html_file}", file=sys.stderr)
    print(f"  {md_file}", file=sys.stderr)
    if not args.no_markdown:
        write_copy(
            parts, title, gen_date, seed_notes, single_label, html_file, args, False, seed_pictures
        )
    _print_paths(args, html_file, md_file)
    return 0


def _print_paths(args: argparse.Namespace, html_file: Path, md_file: Path | None) -> None:
    """With --json: the written paths on stdout, the one stable part of the output."""
    if args.json:
        copy = None if args.no_markdown else html_file.with_suffix(".md")
        paths = {"html": html_file, "annotated": md_file, "markdown": copy}
        print(json.dumps({k: str(v) if v else None for k, v in paths.items()}))


def image_dir_for(html_file: Path, reviewed: bool) -> Path:
    """The picture folder of `html_file`'s GitHub copy: `<stem>-img`, or `<stem>-reviewed-img`."""
    stem = re.sub(r"-(?:reader|reviewed)$", "", html_file.stem)
    return html_file.parent / (f"{stem}-reviewed-img" if reviewed else f"{stem}-img")


def _is_reviewed_copy(html_file: Path) -> bool:
    """Whether `html_file` was written by `--bake`, read from its own title.

    Its name doesn't say (`--bake --output x.html` is a reviewed copy), and its
    picture folder may not exist (a copy with no pictures), so the page is asked.
    """
    try:
        with html_file.open(encoding="utf-8", errors="replace") as f:
            head = f.read(65536)
    except OSError:
        return html_file.stem.endswith("-reviewed")
    return "(reviewed)</title>" in head


def image_dir_collision(html_file: Path, reviewed: bool) -> Path | None:
    """Another html output beside `html_file` that maps to the same picture folder.

    `x.html` and `x-reader.html` both strip to the stem `x`, so both would write
    and prune `x-img/`: one run deleting the other's pictures (#688).
    """
    mine = image_dir_for(html_file, reviewed)
    others = [*html_file.parent.glob("*.html"), *html_file.parent.glob("*.htm")]
    for other in sorted(others):
        if other.name == html_file.name:
            continue
        if image_dir_for(other, _is_reviewed_copy(other)) == mine:
            return other
    return None


def warn_legacy_reviewed_pictures(out_dir: Path, stem: str, md_file: Path) -> None:
    """Warn about pictures an older `-reviewed.md` linked in the shared `<stem>-img/`.

    Older versions shared that folder between the reader and reviewed copies, so a
    rebake leaves the old reviewed pictures behind. They may be committed, so this
    only reports them and never deletes (#687).
    """
    img = out_dir / f"{stem}-img"
    if not md_file.is_file() or not img.is_dir():
        return
    link = re.compile(re.escape(img.name) + r"/([^\s)\"'>]+)")
    old = set(link.findall(md_file.read_text(encoding="utf-8", errors="replace")))
    reader = out_dir / f"{stem}-reader.md"
    keep = (
        set(link.findall(reader.read_text(encoding="utf-8", errors="replace")))
        if reader.is_file()
        else set()
    )
    left = sorted(n for n in old - keep if (img / n).is_file())
    if left:
        print(
            f"⚠  {len(left)} legacy reviewed picture(s) left in {img}/ "
            f"({', '.join(left)}): not deleted, remove them if unwanted",
            file=sys.stderr,
        )


def write_copy(
    parts: list[tuple[str, dict]],
    title: str,
    gen_date: str,
    notes: dict,
    single_label: str,
    html_file: Path,
    args: argparse.Namespace,
    reviewed: bool,
    note_pictures: dict[str, list[str]] | None = None,
) -> None:
    """`<html stem>.md` + `<stem>-img/` beside the HTML: the copy a link should point at."""
    md_file = html_file.with_suffix(".md")
    stem = re.sub(r"-(?:reader|reviewed)$", "", html_file.stem)
    # The reviewed copy has its own directory: both copies number their files from
    # 01, so a shared one let the later run overwrite pictures the other links.
    img_dir = image_dir_for(html_file, reviewed)
    if reviewed:
        warn_legacy_reviewed_pictures(html_file.parent, stem, md_file)
    pics = Pictures(img_dir, args.picture_width, args.picture_quality)
    # Seeded note pictures are read from beside the --notes export; one that
    # sits in this directory is an input, not a stale output.
    pics.sources.update(getattr(args, "note_picture_sources", ()))
    # Document pictures already in this directory are inputs too. Reserve them all
    # before the first name is handed out, or copying an early picture could take
    # the name of one a later section still has to read.
    # Resolved, so a link through a symlink alias still reserves its target.
    for _, p in parts:
        for it in p["items"]:
            pics.sources.update(local_picture_sources(it))
    text, placed = build_github_markdown(
        parts, title, gen_date, notes, single_label, html_file.name, pics, reviewed, note_pictures
    )
    md_file.write_text(text, encoding="utf-8")
    pics.prune()
    where = f" in {pics.dir.name}/" if pics.count else ""
    print(f"✓ GitHub copy, {placed} note(s), {pics.count} picture(s){where}", file=sys.stderr)
    print(f"  {md_file}", file=sys.stderr)


if __name__ == "__main__":
    # Windows consoles default to a legacy codepage (cp1252 and friends);
    # a non-ASCII line must degrade to "?", never take the process down.
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
