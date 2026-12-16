---
name: mutmut-report
description: Runs and reads mutmut mutation testing, giving the mutation score, a badge, and which surviving mutants are real test gaps. Use when the user asks about mutation testing, the mutation score, to run mutmut, or which mutants survived. Not for line coverage (coverage-gaps).
argument-hint: "--module MODULE --max N"
user-invocable: true
metadata:
  section: python
---

# mutmut Survivors Report

Runs the analysis script against a project's `mutants/` workspace and reports
the mutation score, the functions with the most survivors, and which surviving
mutants are real test gaps and which are safe to accept.

CANARY: mutmut-report-loaded-2026-06-02-87a56d2e-e3c5c50abfce45f3

## Step 0 — If there is no `mutants/` yet

Run `mutmut run` first. Config, scoping a big repo, data-file tests and the
badge are in `references/running.md`, which also covers the weekly CI job
(`assets/mutation.yml`, for public repos).

## Step 1 — Run the script

Run it from the directory where `mutmut run` was executed (`cd` there first if
it is another checkout), since it reads `mutants/` from the current directory.
`$ARGUMENTS` is forwarded verbatim — `--module validate`, `--max 20`,
`--venv .venv`. For the badge, prefer `mutmut export-cicd-stats && mutmut badge
--output .github/badges/mutation.json`; `--badge PATH` writes the same shields.io
JSON as a fallback.

```bash
python3 "${CLAUDE_SKILL_DIR}/scripts/analyze_mutmut.py" $ARGUMENTS
```

## Step 2 — Report

0. The score line and the BY FUNCTION table (the most useful view).
1. Modules with real gaps, and how many.
2. For each real gap, the fix: a tighter assertion or a missing case.
3. Equivalent (incl. argparse help text) and untestable mutants, confirmed as
   accepted in one line.
4. The top 2–3 fixes to make next.
