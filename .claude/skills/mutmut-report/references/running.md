# Running mutmut 3

Load this when `mutants/` does not exist yet, or a run misbehaves. Notes from
mutmut 3.10.

## Contents

- [Setup](#setup)
- [Scoping a big repo](#scoping-a-big-repo)
- [Tests that need repo files](#tests-that-need-repo-files)
- [Badge](#badge)
- [Weekly job](#weekly-job)
- [Writing tests that kill survivors](#writing-tests-that-kill-survivors)

## Setup

- Configure under `[tool.mutmut]` in `pyproject.toml`; add `mutants/` to `.gitignore`.
- `mutmut run --max-children N` with N at most cores minus 1.
- Results are cached in `mutants/`: a re-run only retests what changed.

## Scoping a big repo

mutmut copies only `source_paths` and the selected tests into `mutants/`. To
limit a big repo to a few modules, set `source_paths = ["src/"]` and list every
other file in `do_not_mutate`. Pointing `source_paths` at single files breaks the
imports of their sibling modules.

mutmut 3.10 renamed two keys: `paths_to_mutate` is now `source_paths`, and
`tests_dir` is now `pytest_add_cli_args_test_selection` (for example
`["tests/"]`). The old names still work but print a `UserWarning`.

```toml
[tool.mutmut]
source_paths = ["src/"]
pytest_add_cli_args_test_selection = ["tests/"]
```

## Tests that need repo files

- Tests reading repo data files (`connectors/`, `docs/`, `.claude/`, ...) need
  those paths in `also_copy`.
- A test that scans every file in the repo can fail on `mutmut-stats.json`; skip
  it with `pytest_add_cli_args = ["--deselect", "<test id>"]`.

## Badge

Prefer mutmut's own commands; the score then equals what mutmut reports:

```bash
mutmut export-cicd-stats
mutmut badge --output .github/badges/mutation.json
```

As a `make` target:

```make
mutation:  ## run mutmut and write the badge JSON
	mutmut run
	mutmut export-cicd-stats
	mutmut badge --output .github/badges/mutation.json
```

Fallback when `badge` is unavailable: `python3 "${CLAUDE_SKILL_DIR}/scripts/analyze_mutmut.py" --badge .github/badges/mutation.json`
uses the same formula, (killed + timeout) / (total - skipped), but picks its own
colour (80% or more brightgreen, 60% or more yellow, else red; judged on the
rounded one-decimal value).

Commit `.github/badges/mutation.json`, then in the README:

```markdown
![mutation](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/<owner>/<repo>/main/.github/badges/mutation.json)
```

## Weekly job

For a public repo (Actions is free there), copy `assets/mutation.yml` to
`.github/workflows/mutation.yml` and adapt the lines marked `ADAPT` (checkout,
Python and install steps) and pin the actions to your usual SHAs. It runs
twice a week (GitHub evicts caches unused for 7 days), restores and saves `mutants/` through `actions/cache` so each run only
re-tests changed functions and continues unfinished work (a big repo converges
over several weeks; the badge reads "(partial)" until then), then publishes
`mutation.json` to an orphan `badges` branch and lists the top surviving
functions in the run summary. The badge score counts only checked mutants.

```markdown
![mutation](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/<owner>/<repo>/badges/mutation.json)
```

## Writing tests that kill survivors

Assert the exact fields of returned objects (severity, code, line), not "an
issue exists", and cover both branches of each boolean. Leave equivalent
mutants alone (argparse help text, display order, `cast()`).
