#!/usr/bin/env python3
"""page_core.py — the shared look and note behaviour every review page inlines.

`page-core.css` and `page-core.js` sit beside this file. A generator (the spec
reader, the review digest, proofsheet) builds its own body and calls this module
for everything else, so every page is still one self-contained file and every
page looks and behaves the same: tokens, type, buttons, note fields, the
speech-bubble comment control, autosave, export (with the review-notes v1 block)
and import.

    import page_core
    page = page.replace("__CSS__", page_core.css(extra))
    page = page.replace("__JS__", page_core.js({"__LS_NS__": ns, ...}))

`extra` is the page's own CSS. It is held to EXTRA_CSS_MAX_LINES so that the
one stylesheet stays one stylesheet.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
CSS_FILE = HERE / "page-core.css"
JS_FILE = HERE / "page-core.js"
EXTRA_CSS_MAX_LINES = 30

# The JS placeholders a generator fills. Any left unfilled would ship as a
# literal `__NAME__` and break the script, so js() refuses that.
JS_SLOTS = (
    "__LS_NS__",
    "__EXPORT_STEM__",
    "__DOC_LABEL__",
    "__BAKED__",
    "__SOURCE_SHA__",
    "__BUILT__",
)

# The comment control on every page: a speech bubble, which says "comment on
# this" where the old pencil read as "edit this text". Decorative; the button
# that holds it carries the label.
BUBBLE_SVG = (
    '<svg class="bubble" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
    '<path d="M4 4.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H10l-5 4v-4H4a1 1 0 0 1-1-1v-10'
    'a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="2" '
    'stroke-linejoin="round"/></svg>'
)


def css(extra: str = "") -> str:
    """The core stylesheet, followed by the page's own block (at most 30 lines)."""
    extra = extra.strip("\n")
    lines = extra.count("\n") + 1 if extra else 0
    if lines > EXTRA_CSS_MAX_LINES:
        raise ValueError(
            f"page-specific CSS is {lines} lines; the limit is {EXTRA_CSS_MAX_LINES} — "
            "move shared rules into page-core.css"
        )
    core = CSS_FILE.read_text(encoding="utf-8")
    return core + (extra + "\n" if extra else "")


def js(slots: dict[str, str]) -> str:
    """The core script with every placeholder filled in one pass.

    One pass, so a value that happens to contain another slot's token is never
    rewritten by the next replacement.
    """
    missing = [s for s in JS_SLOTS if s not in slots]
    if missing:
        raise ValueError(f"page_core.js: unfilled slots {', '.join(missing)}")

    # The two text slots sit inside single-quoted JS strings in an inline
    # <script>: a quote, a newline or `</script>` in a title would end the string
    # or the script, and every note control on the page would stop working.
    def js_str(s: str) -> str:
        return json.dumps(s)[1:-1].replace("'", "\\'").replace("</", "<\\/")

    filled = {**slots, "__BUBBLE__": BUBBLE_SVG}
    for k in ("__DOC_LABEL__", "__EXPORT_STEM__", "__LS_NS__"):
        filled[k] = js_str(filled[k])
    text = JS_FILE.read_text(encoding="utf-8")
    return re.sub("|".join(map(re.escape, filled)), lambda m: filled[m.group(0)], text)
