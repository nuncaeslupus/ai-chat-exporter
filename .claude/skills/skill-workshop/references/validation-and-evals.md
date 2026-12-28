# Validation and evals

## Contents

- [The validator's check list](#the-validators-check-list)
- [Severity policy](#severity-policy)
- [Evals format](#evals-format)
- [Behavioural evals — iterating on a skill](#behavioural-evals--iterating-on-a-skill)
- [Loading verification — canary + negative control](#loading-verification--canary--negative-control)
- [The audit report](#the-audit-report)
- [Smoke tests](#smoke-tests)

Load when extending the validator, writing a new eval, or interpreting
an audit report.

## The validator's check list

`validate.py <skill_dir>` runs the checks below. Single-skill checks
fire on every run; library-level checks (cosine, listing budget,
duplicate-group drift) are deferred to `audit_library.py`.

| # | Check | Severity |
|---|---|---|
| 1 | Frontmatter shape — required keys, allow-list, length limits, no `<>` | fail |
| 2 | File / folder shape — `SKILL.md` only, kebab-case folder = `name`, single-depth | fail |
| 3 | Description trigger — at least one trigger phrase, third person | warn |
| 4 | Description-overlap (cosine) — pairwise across siblings | warn ≥0.85, fail ≥0.95 *(library-level)* |
| 5 | Body — ≤500 lines fail, ≤400 warn; ≤5,000 tokens warn; balanced fences; no `README/AGENTS.md` | mixed |
| 6 | References — ToC for >100 lines; ≤10,000 tokens warn; linked from SKILL with trigger; one-hop only | fail |
| 7 | Cross-skill safety — no markdown link or path matching peer-skill SKILL or scripts | fail |
| 8 | Path safety — no `..` in any link from SKILL or its references | fail |
| 9 | Scripts referenced exist — under `<skill>/scripts/` or whitelisted Docker path | fail |
| 10 | Script CLI conventions — argparse, allow-list args, forbidden synonyms, `main()` + guard | mixed |
| 11 | Duplication header — declares siblings; SHA mismatch warns *(library-level)* | warn |
| 12 | Taxonomy — capability ⇒ owns ≥1 script; workflow ⇒ owns 0 | warn |
| 13 | Evals — `loading_verification.json` with canary + negative control | fail |

## Severity policy

- `fail` ⇒ exit code 1; the skill cannot be merged.
- `warn` ⇒ exit code 0 but flagged in output; the agent must see it.
- `--severity warn` promotes warnings to failures (use in CI when
  the team is ready to block on a warning).

## Evals format

Every skill ships `evals/loading_verification.json`. Optional extra
evals (capability-specific) live alongside as `evals/<topic>.json`.

```json
{
  "skill": "<skill-name>",
  "canary": "<unique phrase that appears in SKILL.md>",
  "negative_control": "<a fact NOT in SKILL.md, used to detect hallucination>",
  "load_prompts": [
    "<a real user prompt that should activate this skill>"
  ],
  "no_load_prompts": [
    "<a real user prompt that should NOT activate this skill>"
  ]
}
```

The eval is consumed today by:

- `audit_library.py` — cross-checks canary uniqueness across the library.
- Reviewers and skill-workshop's "review this skill" conversational path —
  read load_prompts and no_load_prompts to judge routing.

A future extension of `plugins/skill-workshop/skills/skill-workshop/tests/skills_smoke.sh`
will run live-session probes:

1. Issue a load_prompt to a fresh Claude Code session and assert the
   canary phrase is in the response (skill loaded).
2. Issue a no_load_prompt and assert the canary is **absent**
   (no false-positive trigger).
3. Rename the skill folder, repeat step 1, and assert the canary
   is now absent (negative control — guards against the model having
   memorised the canary from another source).

## Behavioural evals — iterating on a skill

Load-and-route evals prove a skill triggers; they do not prove it does the
job well. When a skill's *behaviour* is being tuned (a wrong step, a missed
case, a model upgrade), keep the eval set honest:

- **Real cases, frozen as seen.** Build cases from real sessions — the
  prompt and files exactly as the model got them, not cleaned up or
  hand-picked. Match the real mix: common paths, edge cases, hard variants.
- **Every correction becomes a case.** When a reviewer or the user fixes a
  skill's output, add that input with the corrected expectation before
  fixing the skill, so the fix is tested and stays fixed.
- **Store why, not only pass/fail.** Each expected outcome carries one line
  of rationale; a label without a reason cannot be re-judged when the rule
  behind it changes. Fix the label, not the skill, when the rule changed.
- **Version and lock the set.** Bump a `version` field in
  `evals/<topic>.json` whenever cases change, and compare runs only within
  one version.
- **Hold some out.** Keep a slice (about 40 %, the description-drift
  check's split) that is never read while editing, and run it only to
  confirm a change did not overfit the visible cases.
- **Several trials per case.** Output varies run to run; one pass is an
  anecdote. Report a pass rate.
- **Read traces, cluster failures, fix the biggest cluster first.** Read
  the full transcript of failing runs (tool calls included), group them by
  cause, fix the largest group, then rerun the whole set to catch
  regressions.
- **Set a budget and a stop rule up front** — a target pass rate or a
  number of rounds — and use a small subset only for quick checks between
  full runs.
- **Weight by cost of the miss.** A missed must-do usually costs more than
  a false alarm; grade it that way.

## Loading verification — canary + negative control

The canary phrase must:

- Appear verbatim **once** in `SKILL.md`.
- Be unique across the library — `audit_library.py` cross-checks.
- Not appear in the description (it must be earned by loading the
  body).
- Be machine-grep-friendly (no special regex chars).

The negative control is a deliberately false fact. If the model
"recalls" it without loading the body, the eval flags hallucination.

## The audit report

`audit_library.py` walks every skill and emits:

- Per-skill `validate.py` exit code summary.
- Description-overlap matrix (cosine ≥0.5 surfaced; ≥0.85 warns; ≥0.95
  fails).
- Listing-budget total in characters with per-skill breakdown.
  Hard ceiling ~8,000 chars (Claude Code listing budget).
- Duplicate-group SHA-status report — for each group of duplicated
  scripts, file SHAs and drift state.
- Aggregate exit code: `0` if all per-skill validates pass and no
  library-level fails; `1` otherwise; `2` on internal error.

## Smoke tests

`plugins/skill-workshop/skills/skill-workshop/tests/skills_smoke.sh` runs the
mechanical pieces today: per-library `audit_library.py` (which
invokes `validate.py` per skill plus library-level checks). The
scripted Claude Code probes described above are a planned
extension. The cross-library aggregate-budget check is owned by
ship and is invoked separately, not by this harness.
