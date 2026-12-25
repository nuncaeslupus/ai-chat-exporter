---
id: t-d13feda1
title: "Claude: pairs unticked in the popup are exported anyway when the chat is rebuilt from the API"
label: "unticked pairs still exported"
priority: 5
tags: [parser]
workspace: EXTENSION
---

Found in the 25 Dec 2026 error review (main bbfc0f7). **Harder task: use the strongest model.**

`runExportPipeline` (`src/extension/content/content-script.ts`) applies the popup's selection to the pairs parsed from the page, then calls `ClaudeApiService.enrichConversation`. When the API holds more pairs than the page showed (`apiPairs.length > conversation.pairs.length`, the PAR-2 branch in `src/core/services/claude-api-service.ts`), every pair is replaced by one built from the API with `selected: true` and the API's own ids. The selection made in the popup is gone, so `getSelectedPairs` returns everything: a question the user unticked is in the file.

The popup never shows these pairs either (GET_CONVERSATION does not enrich), so the user cannot see or untick what will be exported.

The same branch drops `htmlContent`, pictures and web searches read from the page (see the task about unformatted API text).

## Wanted
- A rebuilt conversation keeps the user's selection: pairs the user unticked stay out, and no pair the user never saw is added silently (either show the full list in the popup, or export only what was offered and warn).
- A failing test first: page with 2 pairs, API with 4, one unticked; the unticked one must not be exported.
- Minor, same area: `SelectionService.assignStableIds` keys a pair by a 32-bit hash of the question only; two different questions can share an id.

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
