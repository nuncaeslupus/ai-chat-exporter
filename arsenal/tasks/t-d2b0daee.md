---
id: t-d2b0daee
title: "File name: placeholders inside a chat title are substituted again"
label: "filename placeholder in title"
priority: 10
tags: [extension]
workspace: EXTENSION
---

Found in the 25 Dec 2026 error review (main bbfc0f7).

`FilenameService.fillTemplate` replaces `{platform}`, then `{title}`, then `{date}`, `{time}`, `{datetime}`, `{pairCount}`, `{model}` one after another on the same string. A chat titled `How to use {date} in templates` gets today's date inside its title, and with no model a `{model}` in the title is removed.

## Wanted
- One pass over the template (a single regex with a lookup), so inserted values are never scanned again.
- Test: a title containing `{date}` and `{model}` comes out unchanged.

Gate: replace the placeholder below, in this task's own PR, with the command that runs the new test(s) named above.

## Acceptance gate

<!-- Replace this with a fenced bash block. A gate that is only prose runs
     nothing, and a gate that runs nothing passes everything — `task_select.py`
     reports gate: false for a task with no block, so an unenforced gate is
     visible rather than quietly inert. -->

```bash
# arsenal:gate-placeholder — replace with the real check; it may land in this task's own PR
# e.g. bash tests/surface_probe_test.sh
false
```
