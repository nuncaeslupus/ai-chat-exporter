#!/usr/bin/env python3
"""proofsheet.py — light review pages for evidence: pictures, sound, video, text, diffs.

    proofsheet.py build MANIFEST [--out FILE] [--embed-media | --link-media]
                       [--repo-copy [--notes EXPORT]]
    proofsheet.py import EXPORT [--json]
    proofsheet.py milestone [--out FILE]

`build` writes one self-contained HTML page from a manifest (JSON, or TOML):

    {"title": "Tavern scene, round 2",
     "items": [{"id": "tavern", "label": "Tavern background", "kind": "image",
                "versions": [{"label": "v1", "src": "out/tavern-v1.png"},
                             {"label": "v2", "src": "out/tavern-v2.png"}],
                "context": "Markdown shown above the item"}]}

Kinds: text (Markdown, with paragraph comments), image, audio, video (the
browser's own elements) and diff (a unified diff, coloured). Every item gets a
comment field and a verdict (fine / fix / not-a-bug); two or more versions get a
side-by-side compare of any pair, and images an A/B flip. The look, autosave,
export (review-notes v1) and import are the shared page core.

Media is embedded as data URIs, so the page is one file, until the total passes
`proofsheet-link-mb` (default 20) in arsenal/config.toml: then files are linked
beside the page and the header says so. `--embed-media` / `--link-media` force it.

`--repo-copy` also writes `<page>.md` for committing: the items as Markdown, the
notes and verdicts of `--notes EXPORT` when given, and the media in
`<page>-media/` as `proofsheet-repo-media` allows (auto: up to 5 MB per page;
always; never). Without media the copy keeps the file names.

`milestone` builds one page from the open items in arsenal/evidence/open.jsonl
(`open_items.py`): each item with its context, its picture evidence, and a verdict.
`open_items.py apply EXPORT` then closes every item the export decided.

`import` reads a page's exported notes file and prints its review-notes v1
object (`--json`), or one line counting comments and verdicts.

Exit 0 on success, 1 on a manifest that fails its checks, 2 on a usage error.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import mimetypes
import os
import re
import shutil
import sys
import tomllib
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import page_core
import review_notes

KINDS = ("text", "image", "audio", "video", "diff")
MEDIA = ("image", "audio", "video")
ID_RX = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")
VERDICTS = (("fine", "Fine"), ("fix", "Fix"), ("not-a-bug", "Not a bug"))


class ManifestError(ValueError):
    """The manifest cannot build a page."""


def load_manifest(path: Path) -> dict[str, Any]:
    try:
        raw = path.read_bytes()
        data = tomllib.loads(raw.decode("utf-8")) if path.suffix == ".toml" else json.loads(raw)
    except (OSError, ValueError) as exc:
        raise ManifestError(f"cannot read {path}: {exc}") from exc
    if not isinstance(data, dict) or not isinstance(data.get("items"), list) or not data["items"]:
        raise ManifestError("a manifest is an object with a non-empty `items` list")
    seen: set[str] = set()
    for n, item in enumerate(data["items"], 1):
        if not isinstance(item, dict):
            raise ManifestError(f"item {n} is not an object")
        iid = item.get("id")
        if not isinstance(iid, str) or not ID_RX.match(iid):
            raise ManifestError(f"item {n}: `id` must be a letter then letters, digits, - or _")
        if iid in seen:
            raise ManifestError(f"item {iid!r} appears twice")
        seen.add(iid)
        if not isinstance(item.get("label", ""), str):
            raise ManifestError(f"item {iid!r}: `label` must be text")
        if item.get("kind") not in KINDS:
            raise ManifestError(f"item {iid!r}: kind must be one of {', '.join(KINDS)}")
        versions = item.get("versions")
        if not isinstance(versions, list) or not versions:
            raise ManifestError(f"item {iid!r}: needs a non-empty `versions` list")
        for m, v in enumerate(versions, 1):
            media = item["kind"] in MEDIA
            if not isinstance(v, dict) or not (
                isinstance(v.get("src"), str) or (not media and isinstance(v.get("text"), str))
            ):
                need = "`src`" if media else "`src` or `text`"
                raise ManifestError(f"item {iid!r} version {m}: needs {need} (a string)")
            v.setdefault("label", f"v{m}" if len(versions) > 1 else "")
            if not isinstance(v["label"], str):
                raise ManifestError(f"item {iid!r} version {m}: `label` must be text")
        if len({v["label"] for v in versions}) != len(versions):
            raise ManifestError(f"item {iid!r}: version labels must differ")
    return data


def _md(text: str) -> str:
    try:
        import markdown
    except ImportError:
        print(
            "✗ 'markdown' package not found. Install it: pip install markdown\n"
            "  or run: uv run --with markdown python3 proofsheet.py",
            file=sys.stderr,
        )
        sys.exit(2)
    out: str = markdown.markdown(text, extensions=["tables", "fenced_code", "sane_lists"])
    # Raw HTML a browser swallows would hide the rest of the page.
    return re.sub(r"<(/?)(script|style|title|textarea)", r"&lt;\1\2", out, flags=re.I)


def media_bytes(items: list[dict[str, Any]], base: Path) -> int:
    total = 0
    for item in items:
        for v in item["versions"]:
            if "src" not in v:
                continue
            p = base / v["src"]
            if not p.is_file():
                raise ManifestError(f"item {item['id']!r}: {v['src']} does not exist")
            if item["kind"] in MEDIA:
                total += p.stat().st_size
    return total


def evidence_digest(items: list[dict[str, Any]], base: Path) -> str:
    """A short sha256 prefix over every item's version `src` bytes, one digest per item.

    It goes into the page's storage namespace so notes saved against other
    evidence are not restored onto this page (#690). The cost: each file is read
    once more at build time (the embed already reads media, but `--link-media`
    did not), and the key is page-wide because page-core.js has no room for a
    per-item key, so changing any one file starts every note on the page afresh.
    """
    per_item = []
    for item in items:
        # One fixed-size digest per version, so no byte inside a file can shift
        # the boundary between two versions and keep the same key.
        versions = []
        for v in item["versions"]:
            h = hashlib.sha256()
            if "src" in v:
                with (base / v["src"]).open("rb") as f:
                    for chunk in iter(lambda: f.read(1 << 20), b""):
                        h.update(chunk)
            versions.append(h.hexdigest())
        per_item.append(hashlib.sha256(",".join(versions).encode("ascii")).hexdigest())
    return hashlib.sha256("\n".join(per_item).encode("ascii")).hexdigest()[:8]


def media_src(src: str, base: Path, out_dir: Path, link: bool) -> str:
    path = (base / src).resolve()
    if link:
        return Path(os.path.relpath(path, out_dir.resolve())).as_posix()
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def render_diff(text: str) -> str:
    rows = []
    for line in text.splitlines():
        cls = ""
        if line.startswith(("+++", "---", "diff ", "index ")):
            cls = "dh"
        elif line.startswith("@@"):
            cls = "dk"
        elif line.startswith("+"):
            cls = "da"
        elif line.startswith("-"):
            cls = "dd"
        rows.append(f'<span class="{cls}">{html.escape(line) or " "}</span>')
    return '<pre class="ps-diff">' + "\n".join(rows) + "</pre>"


def render_version(kind: str, v: dict[str, Any], base: Path, out_dir: Path, link: bool) -> str:
    e = html.escape
    if kind in MEDIA:
        src = e(media_src(v["src"], base, out_dir, link))
        alt = e(v.get("label") or v["src"])
        return {
            "image": f'<img src="{src}" alt="{alt}">',
            "audio": f'<audio controls preload="metadata" src="{src}"></audio>',
            "video": f'<video controls preload="metadata" src="{src}"></video>',
        }[kind]
    text = v["text"] if "text" in v else (base / v["src"]).read_text(encoding="utf-8")
    return render_diff(text) if kind == "diff" else f'<div class="sec-body">{_md(text)}</div>'


def render_item(item: dict[str, Any], part: str, base: Path, out_dir: Path, link: bool) -> str:
    e = html.escape
    iid, kind, versions = item["id"], item["kind"], item["versions"]
    label = item.get("label") or iid
    vers = "".join(
        f'<figure class="ps-v" data-ver="{e(v["label"])}">'
        + (f"<figcaption>{e(v['label'])}</figcaption>" if v["label"] else "")
        + render_version(kind, v, base, out_dir, link)
        + "</figure>"
        for v in versions
    )
    cmp = ""
    if len(versions) > 1:
        opts = "".join(f"<option>{e(v['label'])}</option>" for v in versions)
        # Right side defaults to the newest version: in the markup, so a pair the
        # core restores from storage is never overwritten by a script default.
        last = f"<option>{e(versions[-1]['label'])}</option>"
        right = opts[: -len(last)] + last.replace("<option>", "<option selected>")
        flip = (
            ' <button type="button" class="btn ps-flip">A/B flip</button>'
            if kind == "image"
            else ""
        )
        cmp = (
            f'<div class="cmp" data-key="{iid}">Compare <select aria-label="Left version">{opts}'
            f'</select> with <select aria-label="Right version">{right}</select>{flip}</div>'
        )
    verdict = "".join(
        f'<label><input type="radio" name="v-{iid}" value="{v}" data-key="{iid}" '
        f'data-label="{e(label)}"> {t}</label>'
        for v, t in VERDICTS
    )
    context = f'<div class="sec-body">{_md(item["context"])}</div>' if item.get("context") else ""
    ref = f'data-label="{e(label)}" data-part="{e(part)}" data-ref="{iid}"'
    return (
        f'<article class="sec ps-item ps-{kind}" id="{iid}" {ref}>'
        f'<h3 class="sec-h">{e(label)} <span class="chip">{kind}</span></h3>{context}{cmp}'
        f'<div class="ps-vers{" ps-two" if len(versions) > 1 else ""}">{vers}</div>'
        f'<div class="verdict" role="group" aria-label="Verdict">{verdict}</div>'
        f'<div class="note"><label class="note-head" for="n-{iid}">'
        f'<span class="note-ico" aria-hidden="true">{page_core.BUBBLE_SVG}</span>'
        f'<span class="note-label">Your comment</span><span class="note-ref">{iid}</span></label>'
        f'<textarea class="note-ta" id="n-{iid}" data-key="{iid}" {ref} rows="1" '
        f'placeholder="Comment on this item…"></textarea></div></article>'
    )


PAGE_CSS = """
.ps-vers{display:grid;gap:12px;margin:.6em 0}.ps-v{margin:0;min-width:0}
.ps-two{grid-template-columns:1fr 1fr}.ps-two .ps-v:not(.on-a):not(.on-b){display:none}
.ps-v.on-b{order:2}.ps-v figcaption{font-size:12px;font-weight:700;color:var(--muted)}
.ps-v img,.ps-v video{max-width:100%;height:auto;image-rendering:pixelated}
.ps-v audio{width:100%}.ps-flipped .ps-v.on-b{display:none}.ps-flipped{grid-template-columns:1fr}
.cmp{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:14px}
.verdict{display:flex;gap:14px;flex-wrap:wrap;font-size:14px;font-weight:600;margin:.4em 0}
.ps-diff{font-size:13px;line-height:1.45;white-space:pre;overflow:auto}
.ps-diff .da{background:#e6f4ea;display:block}.ps-diff .dd{background:#fde8e8;display:block}
.ps-diff .dk{color:var(--accent);display:block}.ps-diff .dh{font-weight:700;display:block}
.ps-linked{background:var(--note);border:1px solid var(--note-line);border-radius:8px;
  padding:8px 12px}
@media(max-width:640px){.ps-two{grid-template-columns:1fr}}
"""

# Compare and flip touch only the DOM; notes, verdicts and pairs are the core's.
PAGE_JS = """
document.querySelectorAll('.cmp').forEach(function(c){
  var item=c.closest('.ps-item'),vers=item.querySelector('.ps-vers'),s=c.querySelectorAll('select');
  function show(){item.querySelectorAll('.ps-v').forEach(function(f){var v=f.dataset.ver;
    f.classList.toggle('on-a',v===s[0].value);f.classList.toggle('on-b',v===s[1].value&&v!==s[0].value);});}
  s[0].addEventListener('change',show);s[1].addEventListener('change',show);show();
  // A/B flip: one picture in place; each press swaps which one shows.
  var fb=c.querySelector('.ps-flip');
  if(fb)fb.addEventListener('click',function(){
    if(vers.classList.contains('ps-flipped')){
      var t=s[0].value;s[0].value=s[1].value;s[1].value=t;show();}
    else vers.classList.add('ps-flipped');});
  c.addEventListener('change',function(){vers.classList.remove('ps-flipped');});
});
"""

TEMPLATE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="arsenal-source-sha256" content="__SOURCE_SHA__">
<title>__TITLE__ — proofsheet</title><style>__CSS__</style></head><body>
<div class="topbar"><div class="wrap">
  <div class="brand">__TITLE__<small>proofsheet · __GEN_DATE__</small></div>
  <span class="savestate ok" id="savestate">✓ Auto-saving</span>
  <button class="btn" id="btn-import">Import</button>
  <button class="btn primary" id="btn-export">Save / Export</button>
</div></div>
<div class="statusbar"><div class="wrap"><span class="count" id="count">0 / __TOTAL__ notes</span>\
<span class="hint"> · pick a verdict and comment on each item; <strong>Save / Export</strong> \
keeps a file you can send back</span></div></div>
<div id="warnbar"><div class="wrap"><strong>Heads up —</strong> this browser isn't storing your \
notes automatically. Tap <strong>Save / Export</strong> regularly.</div></div>
<div class="wrap"><div class="hero"><h1>__TITLE__</h1>__LINKED__</div>
<section class="part">__BODY__</section></div>
<input type="file" id="file-import" class="hidden-input" multiple \
accept=".md,.markdown,.json,.zip,text/markdown,application/json,application/zip,image/*">
<div class="modal" id="modal"><div class="modal-card" role="dialog" aria-modal="true" \
aria-labelledby="modal-title"><h3 id="modal-title">Your notes</h3>
<p id="modal-p">Downloaded as a Markdown file. You can also copy the text below.</p>
<textarea id="modal-ta" readonly></textarea><div class="modal-actions">
<button class="btn primary" id="modal-copy">Copy</button>
<button class="btn" id="modal-dl">Download again</button>
<button class="btn" id="modal-close">Close</button></div></div></div>
<div class="toast" id="toast" role="status" aria-live="polite" aria-atomic="true"></div>
<script>var SPEC_SEED_NOTES={};var SPEC_SEED_PICTURES={};</script>
<script>__JS__</script><script>__PAGE_JS__</script>
</body></html>
"""


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:60] or "proofsheet"


def build(
    manifest: Path,
    out: Path | None = None,
    link: bool | None = None,
    link_mb: float = 20,
    notes_path: Path | None = None,
) -> tuple[Path, bool]:
    """Write the page; returns its path and whether media was linked."""
    data = load_manifest(manifest)
    base = manifest.resolve().parent
    title = str(data.get("title") or manifest.stem)
    out = out or manifest.with_suffix(".html")
    _not_a_source(out, manifest, data, base)
    if (
        notes_path
        and notes_path.exists()
        and (out.resolve() == notes_path.resolve() or (out.exists() and out.samefile(notes_path)))
    ):
        raise ManifestError(f"{out} is the notes export; the output would overwrite it")
    total = media_bytes(data["items"], base)
    if link is None:
        link = total > link_mb * 1024 * 1024
    body = "".join(render_item(it, title, base, out.parent, link) for it in data["items"])
    page_slug = slug(title)
    linked = (
        f'<p class="ps-linked">Media is linked, not embedded ({total / 1048576:.1f} MB): keep '
        "the media files beside this page when you move or send it.</p>"
        if link and total
        else ""
    )
    source = hashlib.sha256(manifest.read_bytes()).hexdigest()
    evidence = evidence_digest(data["items"], base)
    now = datetime.now(UTC)
    page = TEMPLATE
    for k, v in {
        "__TITLE__": html.escape(title),
        "__SOURCE_SHA__": source,
        "__GEN_DATE__": now.strftime("%Y-%m-%d"),
        "__TOTAL__": str(len(data["items"])),
        "__LINKED__": linked,
        "__CSS__": page_core.css(PAGE_CSS),
    }.items():
        page = page.replace(k, v)
    js = page_core.js(
        {
            "__LS_NS__": f"proofsheet:{page_slug}:{source[:12]}:{evidence}:",
            "__EXPORT_STEM__": page_slug,
            "__DOC_LABEL__": title,
            "__BAKED__": "false",
            "__SOURCE_SHA__": source,
            "__BUILT__": now.strftime("%Y-%m-%dT%H:%MZ"),
        }
    )
    # The body last, in one pass with the scripts: an item's text that quotes a
    # placeholder must not be rewritten.
    fill = {"__BODY__": body, "__JS__": js, "__PAGE_JS__": PAGE_JS}
    page = re.sub("__BODY__|__JS__|__PAGE_JS__", lambda m: fill[m.group(0)], page)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(page, encoding="utf-8")
    return out, link


def _not_a_source(dest: Path, manifest: Path, data: dict[str, Any], base: Path) -> None:
    """Refuse an output path that is the manifest or one of the items' evidence files."""
    srcs = [manifest.resolve()] + [
        (base / v["src"]).resolve() for it in data["items"] for v in it["versions"] if "src" in v
    ]
    if dest.resolve() in srcs or (
        dest.exists() and any(s.exists() and dest.samefile(s) for s in srcs)
    ):
        raise ManifestError(f"{dest} is an input file; the output would overwrite it")


IMAGE_EXT = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg")


def milestone_manifest(rows: list[dict[str, Any]], root: Path) -> dict[str, Any]:
    """One item per open item; picture evidence becomes its versions.

    Store text comes from any PR or agent, so it reaches the Markdown as plain text:
    one line, HTML-escaped, and every Markdown character backslash-escaped, so no tag,
    link, image or emphasis in it is ever rendered.
    """

    def t(value: Any) -> str:
        text = html.escape(" ".join(str(value).split()), quote=False)
        return re.sub(r"([\\`*_{}\[\]()#+\-.!])", r"\\\1", text)

    items = []
    for n, r in enumerate(rows, 1):
        if not isinstance(r.get("id"), str):
            raise ManifestError(f"open item {n} in the store has no `id`")
        bits = [t(r["where"])] if r.get("where") else []
        bits += [f"{k} {t(r[k])}" for k in ("kind", "severity", "confidence") if r.get(k)]
        if r.get("pr"):
            bits.append(f"PR #{t(r['pr'])}")
        bits.append(f"opened {t(r.get('opened', '?'))}")
        context = " · ".join(bits)
        if r.get("fix"):
            context += f"\n\nSuggested fix: {t(r['fix'])}"
        files = [str(f) for f in r.get("evidence") or []]
        pics = [f for f in files if f.lower().endswith(IMAGE_EXT) and (root / f).is_file()]
        rest = [f for f in files if f not in pics]
        if rest:
            context += "\n\nOther evidence: " + ", ".join(t(f) for f in rest)
        label = str(r.get("what") or r["id"])
        what = t(label)
        item: dict[str, Any] = {"id": r["id"], "label": label[:80], "context": context}
        if pics:
            names = [Path(f).name for f in pics]
            labels = (
                names
                if len(set(names)) == len(names)
                else [f"e{n}" for n in range(1, len(pics) + 1)]
            )
            item.update(kind="image", context=f"{what}\n\n{context}")
            item["versions"] = [
                {"label": lb, "src": str((root / f).resolve())}
                for lb, f in zip(labels, pics, strict=True)
            ]
        else:
            item.update(kind="text", versions=[{"text": what}])
        items.append(item)
    return {"title": f"Open items, {datetime.now(UTC).date().isoformat()}", "items": items}


def milestone(out: Path | None = None, link_mb: float = 20) -> tuple[Path, int]:
    """Write the milestone page from the open-items store; returns it and the item count."""
    import tempfile

    import open_items

    try:
        rows = open_items.open_rows(open_items.evidence_dir())
    except open_items.ItemError as exc:
        raise ManifestError(str(exc)) from exc
    if not rows:
        raise ManifestError(f"no open items in {open_items.evidence_dir() / 'open.jsonl'}")
    data = milestone_manifest(rows, Path.cwd())
    out = out or Path(f"milestone-{datetime.now(UTC).date().isoformat()}.html")
    with tempfile.TemporaryDirectory() as tmp:
        m = Path(tmp) / "milestone.json"
        m.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        page, _ = build(m, out, None, link_mb)
    return page, len(rows)


REPO_MEDIA_AUTO_MB = 5


def repo_copy(
    manifest: Path,
    page: Path,
    policy: str = "auto",
    notes: dict[str, Any] | None = None,
    notes_path: Path | None = None,
) -> tuple[Path, bool]:
    """Write `<page>.md` beside the page; returns its path and whether media was copied."""
    data = load_manifest(manifest)
    base = manifest.resolve().parent
    total = media_bytes(data["items"], base)
    keep = policy == "always" or (policy == "auto" and total <= REPO_MEDIA_AUTO_MB * 1048576)
    media_dir = page.with_name(page.stem + "-media")
    md = page.with_suffix(".md")
    if md.resolve() == page.resolve() or (notes_path and md.resolve() == notes_path.resolve()):
        raise ManifestError(f"the repository copy {md} would overwrite the page or the notes")
    _not_a_source(md, manifest, data, base)
    # Media is copied in under fixed names and nothing there is ever deleted: a
    # folder that already holds the manifest's own media is refused instead.
    root = media_dir.resolve()
    for item in data["items"]:
        for v in item["versions"]:
            if "src" in v and (base / v["src"]).resolve().is_relative_to(root):
                raise ManifestError(f"{v['src']} is inside {media_dir}, where the copy writes")
    items = (notes or {}).get("items", {})
    out = [f"# {data.get('title') or manifest.stem}", ""]
    if total and not keep:
        out += [f"_Media not committed ({total / 1048576:.1f} MB, `proofsheet-repo-media`)._", ""]
    for item in data["items"]:
        iid, kind = item["id"], item["kind"]
        out += [f"## {item.get('label') or iid} · `{iid}` · {kind}", ""]
        if item.get("context"):
            out += [item["context"], ""]
        for n, v in enumerate(item["versions"], 1):
            label = v["label"] or f"v{n}"
            if kind in MEDIA:
                src = Path(v["src"])
                if keep:
                    media_dir.mkdir(parents=True, exist_ok=True)
                    dest = media_dir / f"{iid}-{n}{src.suffix}"
                    shutil.copyfile(base / src, dest)
                    rel = f"{media_dir.name}/{dest.name}"
                    out.append(
                        f"- {label}: "
                        + (f"![{label}](<{rel}>)" if kind == "image" else f"[{dest.name}](<{rel}>)")
                    )
                else:
                    out.append(f"- {label}: `{src.name}`")
            else:
                text = v["text"] if "text" in v else (base / v["src"]).read_text(encoding="utf-8")
                # One backtick longer than any run inside, so the text cannot close it.
                runs = [len(r) for r in re.findall(r"`+", text)]
                fence = "`" * max(3, *(n + 1 for n in runs)) if runs else "```"
                lang = "diff" if kind == "diff" else "markdown"
                out += [f"**{label}**", "", fence + lang, text.rstrip("\n"), fence, ""]
        out.append("")
        got = items.get(iid) or {}
        if got.get("verdict") or got.get("note") or got.get("blocks") or got.get("pics"):
            out.append(f"> **Verdict:** {got.get('verdict') or '—'}")
            if got.get("compare"):
                out.append(f"> **Compared:** {' vs '.join(got['compare'])}")
            out += [f"> {ln}" for ln in str(got.get("note", "")).splitlines()]
            for blk in got.get("blocks", []):
                quote, note = (" ".join(str(blk.get(k, "")).split()) for k in ("quote", "note"))
                out += [f"> ¶ “{quote}” — {note}"]
            if got.get("pics"):
                out.append("> **Pictures:** " + ", ".join(f"`{p}`" for p in got["pics"]))
            out.append("")
    md.write_text("\n".join(out).rstrip() + "\n", encoding="utf-8")
    # "Kept" is true when there was no media to leave out.
    return md, keep or not total


NOTES_MAX_BYTES = 16 * 1024 * 1024  # a notes .md; pictures are separate members


def _export_text(path: Path) -> str:
    """An export's Markdown: the file, or the notes file inside a .zip export."""
    if path.suffix.lower() != ".zip":
        return path.read_text(encoding="utf-8")
    try:
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if n.lower().endswith(".md")]
            if not names:
                raise review_notes.NotesError(f"{path} holds no notes file (.md)")
            info = z.getinfo(names[0])
            if info.file_size > NOTES_MAX_BYTES:
                raise review_notes.NotesError(f"{path}: {names[0]} is larger than a notes file")
            with z.open(info) as f:
                data = f.read(NOTES_MAX_BYTES + 1)
            if len(data) > NOTES_MAX_BYTES:
                raise review_notes.NotesError(f"{path}: {names[0]} is larger than a notes file")
            return data.decode("utf-8")
    except zipfile.BadZipFile as exc:
        raise review_notes.NotesError(f"{path} is not a readable .zip") from exc


def _setting(key: str, default: Any) -> Any:
    try:
        import arsenal_config

        return arsenal_config.load(Path.cwd())[0].get(key, default)
    except Exception:  # a broken config must not stop a review page
        return default


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="write one HTML review page from a manifest")
    b.add_argument("manifest", type=Path)
    b.add_argument("--out", type=Path)
    mode = b.add_mutually_exclusive_group()
    mode.add_argument("--embed-media", dest="link", action="store_false", default=None)
    mode.add_argument("--link-media", dest="link", action="store_true")
    b.add_argument("--repo-copy", action="store_true", help="also write a Markdown copy")
    b.add_argument("--notes", type=Path, help="an exported notes file for the copy")
    i = sub.add_parser("import", help="print an export's review-notes v1 object")
    i.add_argument("export", type=Path)
    i.add_argument("--json", action="store_true")
    ms = sub.add_parser("milestone", help="one page from the open items, to decide them")
    ms.add_argument("--out", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.cmd == "milestone":
            page, n = milestone(args.out, float(_setting("proofsheet-link-mb", 20)))
            print(
                f"proofsheet: wrote {page} ({n} open item(s)); "
                "decide them, export, then `open_items.py apply EXPORT`"
            )
            return 0
        if args.cmd == "import":
            obj = review_notes.parse_block(_export_text(args.export))
            if args.json:
                print(json.dumps(obj, ensure_ascii=False, indent=2))
            else:
                its = obj["items"].values()
                print(
                    f"proofsheet: {len(obj['items'])} item(s), "
                    f"{sum(1 for x in its if x.get('verdict'))} verdict(s) in {args.export}"
                )
            return 0
        if args.notes and not args.repo_copy:
            parser.error("--notes goes with --repo-copy")
        notes = review_notes.parse_block(_export_text(args.notes)) if args.notes else None
        out, linked = build(
            args.manifest,
            args.out,
            args.link,
            float(_setting("proofsheet-link-mb", 20)),
            args.notes,
        )
        msg = f"proofsheet: wrote {out}" + (" (media linked)" if linked else "")
        if args.repo_copy:
            md, kept = repo_copy(
                args.manifest,
                out,
                str(_setting("proofsheet-repo-media", "auto")),
                notes,
                args.notes,
            )
            msg += f"; repo copy {md}" + ("" if kept else " (media not committed)")
    except (ManifestError, review_notes.NotesError, OSError) as exc:
        print(f"proofsheet: {exc}", file=sys.stderr)
        return 1
    print(msg)
    return 0


if __name__ == "__main__":
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
