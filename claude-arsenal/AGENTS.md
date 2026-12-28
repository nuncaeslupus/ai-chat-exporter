# Claude Arsenal

<!-- claude-arsenal v5.74.0 — imported via @claude-arsenal/AGENTS.md -->

This file is in context on every turn, so it holds only what a session needs before it
knows what kind of session it is. The rest lives in `claude-arsenal/references/`: plain
paths, opened on demand (table at the end).

Paths starting `arsenal/` are the host-owned tree; setting `ARSENAL_HOME` relocates all of
them. `claude-arsenal/` is the vendored bundle and never moves.

---

## How to work

- **Helmwork is the method.** The person decides; the AI builds, verifies, and brings what
  is doubtful with evidence; every correction leaves a test, check or rule.
  → `claude-arsenal/references/helmwork.md`
- **Finish the task.** On an unattended run, carry the work to its end; stop only when
  blocked or before a risky step. A question or problem description gets an assessment first.
- **How often to ask** is `autonomy` in `arsenal/config.toml`: `ask-often` (confirm each step),
  `ask-when-blocked` (default), `autonomous` (never wait on the user for reversible work).
- **Reports lead with the outcome.** Add sections (done / not done / questions / next) only
  when they have content, and keep the whole report short.
- **Keep people's names out of files.** Don't write the owner's or anyone's personal name
  into files or commit messages you write; say "the owner", or their GitHub username
  when there is more than one person. Required attribution lines and fields that must
  name someone (licence, package author) are exempt.
- **Keep big output out of context.** Run tests, builds and installs through
  `bash claude-arsenal/bin/quiet_run.sh <label> -- <cmd>` (summary + log path, exit kept);
  read large files via `outline.sh`, `grep -n`, `sed -n` ranges or `jq` paths, not whole.
- **Name tasks by label.** When you mention a task to the user, write its label followed by
  the id, e.g. `tag only green CI (t-1a2b3c4d)`; a bare id tells them nothing.

---

## Session-start protocol

At the start of every session (fresh start, context compaction, or cold restart):

0. **Run** `bash claude-arsenal/bin/session_start.sh` (update check, refresh, capability map,
   task board). Report what it flags and follow each line's own instruction; exit 1 means a
   step failed, so treat the counts as unverified. `ACTION:` lines are yours, since they need
   your GitHub tools → `claude-arsenal/references/queue-seeding.md`. An uninstalled section
   that covers the task: say so once, then do what was asked.
1. **Read handover**: `arsenal/session/handover.md` if it has content (a snapshot: re-read
   the board before resuming), and `status/ideas.md` when the board counts exploring ideas.
   On work longer than a few steps keep `tmp/<id-or-slug>-notes.md` with a `## Resume`
   section (Decided / Ruled out / Next step); after compaction it and `git status` are the
   state, and a hook re-injects it.
2. **Pick up work** → `claude-arsenal/references/worker-loop.md`. Nothing selected: seed from
   a plan (`queue-seeding.md`), else report done or ask.
3. **Before ending with open work**: audit claimed tasks and open PRs, print the table, write
   the handover (`/session-end` only if `handoff` is `yes`)
   → `claude-arsenal/references/github-automation.md`

---

## Completion and queue work

- Every change reaches the default branch through a PR, ad hoc work included; never push
  to it directly.
- A task is `arsenal/tasks/<id>.md`, read from the default branch; its gate is a fenced
  ` ```bash ` block, fixed for the task's life → `claude-arsenal/references/state-layout.md`
  § Task format, `claude-arsenal/references/evidence-gates.md`.
- Claim with `bash claude-arsenal/bin/claim_task.sh <id>` and obey its result: `lost` means
  take the next task, never retry to win → `claude-arsenal/references/claiming-internals.md`.
- Open a task's PR with `open_task_pr.sh` (it writes `Closes #<issue>`). Before merging, run
  `bash claude-arsenal/bin/merge_ready.sh <pr>`: exit 0 means merge, without asking the user
  → `claude-arsenal/references/github-automation.md`

---

## Specs and plans

With the `workflow` skills installed, idea work goes through `explore-idea`, spec work
through `specify`, plan work through `design`, not another plugin's brainstorming or
planning skill. No plan precedes the approved annotated spec. Hand every spec or plan to
the user as the HTML from `create_reader.py`. Draw a diagram as a fenced spec where the host
renders one, never hand-drawn SVG or ASCII art → `claude-arsenal/references/diagrams.md`.

---

## References — read the one you need, when you need it

Paths under `claude-arsenal/`:

- `references/worker-loop.md`: dispatching workers
- `references/orchestrator-tick.md`: running the board unattended
- `references/queue-seeding.md`: empty queue or filed issues to import
- `references/evidence-gates.md`: writing or trusting a gate
- `references/claiming-internals.md`: a claim misbehaves
- `references/github-automation.md`: completing work, ending a session (`references/ci-minutes.md` when Actions minutes are short or CI is slow: a run over ~5 min, or more than one run per PR)
- `references/quota-governance.md`: the loop stopped before dispatch
- `references/pre-pr-review.md`: about to open a PR
- `references/lean-code.md`: implementing or reviewing a diff
- `references/secure-development.md`: untrusted input, auth, subprocess, files, network, secrets
- `references/permissions.md`: a call denied or blocked by auto mode, or the stop gate held a session
- `references/digest.md`: a PR opened or got a new head, session end, digest decisions back
- `references/performance-tuning.md`: slow loop or an `ARSENAL_*` knob
- `references/state-layout.md`: file locations, task states and format
- `references/repo-housekeeping.md`: license or publishing
- `references/annotatable-reader.md`: handing over a spec or plan
- `references/capability-map.md`: a task looks like a skill's job
- `references/helmwork.md`: planning a milestone, building a tool, or after a correction
