# Permissions, auto mode and the session-end gate

Load this when a tool call is denied or blocked by auto mode, when a session is
held at Stop by `stop_gate.sh`, or when setting up a repo for unattended work.

## Three layers, checked in this order

| Layer | Where it lives | What it is for |
|---|---|---|
| `permissions.deny` | `.claude/settings.json` (committed) | Actions nobody may take: checked before auto mode's classifier and before any allow rule. |
| `permissions.ask` | `.claude/settings.json` | A human checkpoint on one command family, such as `Bash(git push *)`. |
| Auto mode classifier | user or managed settings only | Everything else: judges each call against the task and the trusted environment. |

Put on the deny list only what cannot be undone. Wrong code is reversible and
belongs to review and CI, not to a permission rule.

## The starter deny rules

`/init` writes a narrow set into `.claude/settings.json` while `deny-rules` is
`true` (the default): `git reset --hard`, `git push --force` / `-f`,
`git clean -f…`, `git checkout -- …`, and reads of `.env`, `.env.local`,
`.env.*.local`, `~/.ssh/` and `~/.aws/credentials`. `--force-with-lease` is not
blocked. Vendored scripts that run these commands themselves
(`worker_postcheck.sh`) are not affected: a rule matches Claude's own tool call,
not a program it starts.

- Add your own rules beside them. Each starter rule is offered once, so one
  you delete stays deleted. `/init` records what it added in
  `.claude/arsenal-deny-rules.json` and only ever removes those.
- `deny-rules = false` (a top-level key in `arsenal/config.toml`, above any
  `[table]`) removes the starter set on the next `/init`.
- A denied call is final for the session. Do not rephrase the command to get
  around it (`git -C . reset --hard` is still the same action): ask the user.

## Auto mode's trusted environment

By default the classifier trusts only the working directory and the repo's
configured remotes. Pushing to another repo in the same org, writing to a team
bucket or calling an internal API gets blocked until the environment names it.

The classifier does **not** read `autoMode` from `.claude/settings.json`: a
committed file could otherwise grant itself trust. So this is the user's step,
not something `/init` can ship:

- Run `/auto-mode-setup` in a terminal session: it drafts entries from the repo
  and recent sessions and writes them to `~/.claude/settings.json`.
- Or add prose entries by hand, keeping `"$defaults"`:
  ```json
  { "autoMode": { "environment": [
      "$defaults",
      "Source control: github.com/yourorg and all repos under it",
      "Trusted internal domains: *.internal.example.com"
  ] } }
  ```
- `claude auto-mode config` shows the effective rules.

The classifier also reads the project-root `CLAUDE.md` loaded at launch, so a
standing boundary ("never deploy to production") belongs there or in a deny
rule, not only in a message that compaction can drop.

When a call is blocked and the action was intended, tell the user what it was
and its target; a one-off they confirm by name can be retried.

## The session-end gate

`stop_gate.sh` is a Stop hook. When the tree holds changes against the base
branch that the gate has not passed on, it runs `fast_gate.sh` (`preflight-gate`,
else `host-gate`) and blocks the stop with exit 2 on failure, printing the tail
of the output. It is silent when nothing changed, when the same tree already
passed, or when no gate is declared.

When it blocks: fix what the gate reports and stop again. If the tree is red
on purpose (a test-first red step, a question for the user) or the gate cannot
pass in this environment, say so in the reply and stop again. After two blocks
in one session it stays quiet until the gate passes. `stop-gate = "off"` turns
it off for the repo.
