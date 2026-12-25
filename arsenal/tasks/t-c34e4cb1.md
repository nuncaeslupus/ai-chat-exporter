---
id: t-c34e4cb1
title: "Popup: the chosen format is remembered in two places, and the site check matches substrings"
label: "popup format and site check"
priority: 10
tags: [extension]
workspace: EXTENSION
---

Found in the second pass of the 25 Dec 2026 error review (main bbfc0f7).

- The popup keeps the chosen format in its own `localStorage` (`lastExportFormat`, read with an unchecked cast), while the content script, the keyboard shortcut and the several-chats page use `chrome.storage.local` (`last_export_format`), written only after an export. So Ctrl+Shift+E can export in a different format from the one shown in the popup, and a context-menu export does not change what the popup shows. Use the one stored value, validated against `EXPORT_FORMATS`.
- `checkCurrentPage` decides a page is supported with `url.hostname.includes(domain)`, so `notchatgpt.com.example` counts as supported and the popup then shows "reload needed" instead of "not supported". Match the host exactly (or by dot-suffix), ideally from the single host list of the supported-sites task.

## Wanted
- Tests: choosing a format in the popup changes what the shortcut exports; a look-alike host shows the unsupported screen.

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
