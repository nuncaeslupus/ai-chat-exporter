---
id: t-345ebbac
title: "DOCX export: links are not clickable"
label: "clickable links in docx"
priority: 10
tags: [exporters]
workspace: EXPORTERS
---

Found in the second pass of the 25 Dec 2026 error review (main bbfc0f7).

`DocxExporter` renders a link as underlined text followed by the address in brackets (`docx-exporter.ts`, case `'link'`, with a note that the library does not support hyperlinks there). The `docx` package has `ExternalHyperlink`; PDF and HTML already make links clickable. Web-search sources in DOCX have the same shape.

## Wanted
- Inline links and source links are real hyperlinks (after the shared address check of the link-checks task), with the visible text unchanged.
- Test: the generated document.xml contains a hyperlink relationship for a link in the fixture.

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
