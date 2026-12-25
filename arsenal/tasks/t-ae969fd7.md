---
id: t-ae969fd7
title: "Narrow what chat sites can load from the extension"
label: "narrow web accessible resources"
priority: 10
tags: [security]
workspace: EXTENSION
---

Found in the 25 Dec 2026 error review (main bbfc0f7). Hardening, privacy.

`web_accessible_resources` in both browser manifests lists `assets/*.js`, `_locales/*/messages.json` and `fonts/pdf/*` for all supported sites. Check what really must be listed for the content-script loader (`build/vite.content.ts`) and whether Chrome's `use_dynamic_url` works with it.

## Wanted
- The smallest list that still lets the content script load its chunks, locale bundle and fonts in Chrome, Edge and Firefox.
- `build/check-release.cjs manifest` pins the result.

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
