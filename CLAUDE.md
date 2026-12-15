---
name: ai-chat-exporter
description: Browser extension to export AI chatbot conversations to multiple formats
---

# AI Chat Exporter

**For development, see: [`docs/dev/README.md`](docs/dev/README.md)**

Quick commands:
```bash
pnpm install     # Install
pnpm dev:chrome  # Develop
pnpm test        # Test
pnpm validate    # Check all
```

Documentation: `docs/README.md`

## Reviewing and merging

Every PR needs green CI and a review before it merges. CodeRabbit does not review this
repo on its own, so ask it with a `@coderabbitai review` comment on each PR; its plan
allows about one review an hour. If it will not review, review the diff yourself and
record that review as a PR comment. Then merge: do not wait for the owner.

<!-- claude-arsenal: auto-managed -->
## Automatic session protocol

**Spawned by another session with a task assigned?** Skip to it: implement, run the
gate, and let `claude-arsenal/bin/open_task_pr.sh` push. If it prints `branch:<name>`,
return that line and stop. Never claim or release.

Otherwise, every session, without waiting to be asked, run the session-start protocol
below (`session_start.sh`, then `task_select.py`). Handover: `arsenal/session/handover.md`.
Specs and plans: `status/specification.md`, `status/plan.md` (a workspace's at
`arsenal/project/<ws>/`), also for another plugin's brainstorming or planning skill.

@claude-arsenal/AGENTS.md
<!-- /claude-arsenal: auto-managed -->
