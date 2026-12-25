---
id: t-f31e83bb
title: "Markdown export does not escape special characters in ordinary text"
label: "markdown export escaping"
priority: 5
tags: [exporters]
workspace: EXPORTERS
---

Found in the 25 Dec 2026 error review (main bbfc0f7).

`StructuredMarkdownExporter.renderInline` (`src/core/exporters/structured-md-exporter.ts`) writes text items as they are. Only the leading block marker, table pipes and web-search titles are escaped. So text that was literal on the page changes meaning in the .md file: `*`, `_`, backticks, `[x](y)`, `<tag>` (becomes raw HTML in most viewers, and is dropped when the file is printed), a backtick inside inline code, `]` or `)` inside a link's text or address.

## Wanted
- Escape inline text, link text and link addresses; pick a code-span fence longer than any backtick run inside.
- Round-trip tests: text with each of these characters renders back as the same visible text.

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
