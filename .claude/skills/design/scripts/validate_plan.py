#!/usr/bin/env python3
"""validate_plan.py — structural lint for a status/plan.md document.

Checks that a produced plan has the sections and table columns the `design`
workflow requires — shape, not content. It confirms the Technical solution,
Implementation tasks, Evidence log, and Sign-off sections exist, that the task
table carries the required columns (including the measurable Gate), and that the
Evidence log table carries the columns gate-check's run_gate.py expects.

It also holds the `### Dependency graph` to the task table: every Depends entry
must be reachable in the ```drawspec graph (a path counts, so the transitive
reduction sync_plan_graph.py draws, split by phase past drawspec's budget, is
accepted), and every graph edge must be declared or implied by Depends; each
one that is not is named. It never demands an edge set create_reader.py would
refuse to draw. A graph that is not a drawspec fence (the ASCII art earlier
templates seeded), or one fence past drawspec's one-flow budget, is a warning —
printed as a `  ! ` line with the fix, exit code unaffected. So is an optional
Touches column naming one file for two tasks with no Depends path between them:
they would run in parallel and conflict at merge. A literal path in HOTSPOT_MIN or
more tasks' Touches is reported once as a registry hotspot instead of pairwise: the
fix there is a layout change (one file per element, auto-discovered), not more edges.

It is otherwise deliberately shallow: gate values and evidence completeness are
checked by the `gate-check` skill (run_gate.py), not here. This script only verifies the
plan is well-formed enough for that audit to run.

It also reads the review record in the header (see _review_record.py): a notes
file the header names must be committed beside the plan. `--require-approved`
additionally demands a **Status** approving the current revision — run it
before seeding tasks or starting execution from the plan.

Human-readable on stdout; problems on stderr. Exit 0 = well-formed, 1 = missing
sections or columns, a drawspec dependency graph that disagrees with Depends, a notes file
not in the repo, or (with --require-approved) no backed approval, 2 = usage error
(file missing).
"""

import argparse
import fnmatch
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _review_record as review_record
import sync_plan_graph as plan_graph

REQUIRED_SECTIONS = ("Technical solution", "Implementation tasks", "Evidence log", "Sign-off")
TASK_COLUMNS = ("t#", "description", "gate", "tests")
EVIDENCE_COLUMNS = ("measured", "command", "sha", "env")
DELIM_CELL = re.compile(r"^:?-+:?$")
# A starting value: five tasks on one file is where serializing them costs more than
# the refactor that removes the shared file.
HOTSPOT_MIN = 5


def headings(text: str) -> list[str]:
    return [ln[3:].strip().lower() for ln in text.splitlines() if ln.startswith("## ")]


def table_rows(text: str) -> list[list[str]]:
    """Return normalized non-empty cells for every table row, skipping delimiter rows."""
    rows: list[list[str]] = []
    for line in text.splitlines():
        if "|" not in line:
            continue
        cells = [c.strip().strip("`").lower() for c in line.split("|") if c.strip()]
        if not cells or all(DELIM_CELL.match(c) for c in cells):
            continue
        rows.append(cells)
    return rows


def find_table(rows: list[list[str]], marker: str) -> list[str] | None:
    """The first table row whose cells include the marker column exactly (the header).

    Exact match (not substring) mirrors run_gate.py's `"gate" in headers`, so the two
    scripts agree on which table is the gate/evidence table and a stray body cell
    containing the word is never mistaken for a header.
    """
    for cells in rows:
        if marker in cells:
            return cells
    return None


def _overlaps(a: str, b: str) -> bool:
    """Could the two paths name a common file? Errs toward yes: a false overlap only
    serializes two tasks, a missed one costs a merge conflict.

    A glob is cut at its first wildcard and compared by that literal prefix, so `*.py`
    overlaps everything and `src/*.py` overlaps `src/a/*`; `.`, `/` or `./` is the repo."""
    if not a.strip() or not b.strip():
        return False
    a, b = (p.strip().strip("/").removeprefix("./") for p in (a, b))
    a, b = ("" if p == "." else p for p in (a, b))
    cut = [min((p.find(c) for c in "*?[" if c in p), default=-1) for p in (a, b)]
    if -1 not in cut:
        pa, pb = a[: cut[0]], b[: cut[1]]
        return pa.startswith(pb) or pb.startswith(pa)
    if cut[0] != -1 or cut[1] != -1:
        glob, lit = (a, b) if cut[0] != -1 else (b, a)
        pre = glob[: min(c for c in cut if c != -1)]
        return lit.startswith(pre) or pre.startswith(lit) or fnmatch.fnmatchcase(lit, glob)
    return not a or not b or a == b or a.startswith(b + "/") or b.startswith(a + "/")


def _norm(path: str) -> str:
    return path.strip().strip("/").removeprefix("./")


def touch_warnings(text: str, hotspot_min: int = HOTSPOT_MIN) -> list[str]:
    """Pairs of tasks free to run in parallel (no Depends path) whose Touches overlap,
    and registry hotspots: one literal path in `hotspot_min`+ tasks, reported once."""
    rows = plan_graph.task_table(text)
    col = next((k for k in rows[0] if k.startswith("touch")), None) if rows else None
    parsed = plan_graph.task_edges(text)
    if col is None or parsed is None:
        return []
    reach = plan_graph._reach(parsed[1])
    touched: list[tuple[str, list[str]]] = []
    for row in rows:
        m = plan_graph.TASK_ID_RE.search(row.get("t#", ""))
        if m:
            paths = [p.strip().strip("`") for p in row.get(col, "").split(",")]
            touched.append((m.group(0), [p for p in paths if p.strip("—- ")]))
    by_path: dict[str, list[str]] = {}
    for t, paths in touched:
        # Only a literal file: a glob or a directory (`src/`) names no one registry.
        for p in dict.fromkeys(_norm(x) for x in paths if not x.strip().endswith("/")):
            if not any(c in p for c in "*?[") and p not in ("", "."):
                by_path.setdefault(p, []).append(t)
    hot = {p: ts for p, ts in by_path.items() if len(ts) >= max(2, hotspot_min)}
    out = [
        f"registry hotspot: {p} is in {len(ts)} tasks' Touches ({', '.join(ts)}) — they "
        "can only run one at a time; split it into one file per element, auto-discovered "
        "(generate the schema, lists and docs tables from them), as a first task they all "
        "depend on"
        for p, ts in hot.items()
    ]
    for i, (a, pa) in enumerate(touched):
        for b, pb in touched[i + 1 :]:
            if b in reach.get(a, ()) or a in reach.get(b, ()):
                continue
            hit = next(
                (
                    x
                    for x in pa
                    for y in pb
                    if _overlaps(x, y) and not (_norm(x) == _norm(y) and _norm(x) in hot)
                ),
                None,
            )
            if hit:
                out.append(
                    f"{a} and {b} both touch {hit} with no Depends path between them — "
                    "they run in parallel and conflict at merge; add a Depends edge"
                )
    return out


def lint(text: str) -> list[str]:
    problems: list[str] = []
    present = headings(text)
    for name in REQUIRED_SECTIONS:
        if not any(name.lower() in h for h in present):
            problems.append(f"missing required section ## {name}")

    rows = table_rows(text)
    task_hdr = find_table(rows, "gate")
    if task_hdr is None:
        problems.append("no Implementation tasks table with a Gate column found")
    else:
        for col in TASK_COLUMNS:
            if not any(col in c for c in task_hdr):
                problems.append(f"task table missing required column '{col}'")

    ev_hdr = find_table(rows, "measured")
    if ev_hdr is None:
        problems.append("no Evidence log table (a 'Measured' column) found")
    else:
        for col in EVIDENCE_COLUMNS:
            if not any(col in c for c in ev_hdr):
                problems.append(f"evidence table missing required column '{col}'")

    problems += plan_graph.graph_problems(text)
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--input",
        default="status/plan.md",
        help="plan file to check (default: status/plan.md)",
    )
    parser.add_argument(
        "--require-approved",
        action="store_true",
        help="also fail unless **Status** approves the current revision, backed by a "
        "committed notes file or an explicit `without annotations`",
    )
    args = parser.parse_args()

    path = Path(args.input)
    if not path.exists():
        print(f"✗ {path} not found — pass --input <plan>", file=sys.stderr)
        return 2
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        print(f"✗ failed to read {path}: {exc}", file=sys.stderr)
        return 2

    problems = lint(text) + review_record.notes_problems(text, path)
    if review_record.revision(text) is None:
        print("  · no **Revision** header line yet — see the template's header block")
    for w in plan_graph.graph_warnings(text) + touch_warnings(text):
        print(f"  ! {w}")
    if args.require_approved:
        problems += review_record.approval_problems(text, path)
    if problems:
        for p in problems:
            print(f"  ✗ {p}")
        print(f"\n{path}: {len(problems)} structural problem(s)")
        return 1
    print(f"✓ {path}: required sections and table columns present")
    return 0


if __name__ == "__main__":
    # Windows consoles default to a legacy codepage (cp1252 and friends);
    # a non-ASCII line must degrade to "?", never take the process down.
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
