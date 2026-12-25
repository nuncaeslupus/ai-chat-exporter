---
id: t-0336bbaa
title: "Text written into exports by parsers and services is English only"
label: "translate parser-made text"
priority: 5
tags: [i18n]
workspace: EXPORTERS
---

Found in the second pass of the 25 Dec 2026 error review (main bbfc0f7).

The exporters take their labels from the 19 locale bundles, but several strings that end up in the exported file are written in English where the content is read:
- Claude parser: `[Web Search: ...]`, `Found N results`, `[Uploaded images: ...]`, `Untitled Artifact`, `Claude Conversation`.
- ChatGPT parser: `[Uploaded images: ...]`, `[Canvas Content]`, `[Generated Image]`, `[Image: ...]`, `[<Widget>: rendered in an embedded viewer ...]`.
- Gemini parser: `Attached picture`, `Attached file: ...`, `Canvas: ...` and its live-preview note, `Deep Research`, `Gemini (<mode> mode)`.
- DeepSeek and Grok parsers and `grok-api-service.ts`: `[Attached: ...]`, `[Diagram]`, `Web search`.
- `claude-channel-service.ts`: `Main chat`, `Contents`, `Thread N`, `[card]`; content script: `Stopped after N of M chats`.
- TXT exporter: `[Image: image]`.

A user who chose Spanish gets Spanish headings around English notes.

## Wanted
- Each of these goes through `getMessage` with a key in every locale (the locale-completeness test then guards them).
- Test: with a non-English override loaded, none of the listed strings appears in a parsed fixture's output.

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
