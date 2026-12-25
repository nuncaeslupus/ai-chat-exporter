---
id: t-fe9ab6c2
title: "Claude: chats read from the API export as raw markdown source (classic projects, rebuilt long chats)"
label: "API chats export unformatted"
priority: 5
tags: [exporters]
workspace: EXPORTERS
---

Found in the 25 Dec 2026 error review (main bbfc0f7).

`ClaudeApiService.buildMessageFromApi` returns `content` only (the API's markdown text) and no `htmlContent`. `ConversationStructureService` then renders such a message as one plain paragraph, so PDF, DOCX and HTML show `**bold**`, `## headings`, tables and code fences as literal source text.

This affects whole classic Claude projects (`parseClaudeProject` -> `pairsFromApi`) and any chat rebuilt from the API (PAR-2 branch of `enrichConversation`). New-style projects already do it right: `parseClaudeChannel` passes the text through `markdownToSafeHtml()`.

## Wanted
- One shared path that turns API markdown into sanitized HTML for every API-built message.
- Test: an API message with a heading, a list and a code fence yields heading/list/code blocks, not one paragraph.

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
