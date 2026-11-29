---
name: proofsheet
description: Builds a light HTML review page for pictures, sound, video, text or diffs, and reads its notes and verdicts back. Use when the user wants work reviewed item by item. Not for specs or plans (reader).
user-invocable: true
metadata:
  section: workflow
---

# proofsheet

Turns a set of outputs (images, audio, video, text, diffs) into one self-contained
page where a person leaves a comment and a verdict (fine / fix / not-a-bug) on each
item, compares versions, and exports the result. The export comes back as JSON.

CANARY: proofsheet-loaded-2026-11-29-fb78d23e-92c27ac3770eb470

## When to load

- Generated or changed assets need a person's eye before they are accepted: "show me
  the three takes", "let me compare v1 and v2", "review these screens".
- An export from a proofsheet page came back and its verdicts need acting on.
- The open-items store (`arsenal/evidence/open.jsonl`) has questions to decide at a
  milestone.

A spec or plan goes to the annotatable reader (`create_reader.py`), not here; a PR
round goes to the review digest.

## How to use

1. Write a manifest beside the outputs (JSON; TOML accepted). Paths are relative to it:

   ```json
   {"title": "Tavern scene, round 2",
    "items": [{"id": "tavern", "label": "Tavern background", "kind": "image",
               "context": "Markdown: what changed, what to look at",
               "versions": [{"label": "v1", "src": "out/tavern-v1.png"},
                            {"label": "v2", "src": "out/tavern-v2.png"}]}]}
   ```

   Kinds: `text` (Markdown, with paragraph comments), `image`, `audio`, `video`, `diff`
   (a unified diff file). Ids start with a letter. Two or more versions get a compare
   view.

2. Build and hand over the page:

   ```bash
   python3 claude-arsenal/scripts/proofsheet.py build MANIFEST [--out FILE] [--repo-copy]
   ```

   Media is embedded until `proofsheet-link-mb` (20 MB); past it the files are linked
   and must travel with the page. `--repo-copy` also writes `<page>.md` for committing,
   with media as `proofsheet-repo-media` allows (`auto` up to 5 MB, `always`, `never`).

3. Read the export the person sends back:

   ```bash
   python3 claude-arsenal/scripts/proofsheet.py import EXPORT --json
   ```

   Act on every `fix` verdict and note; `fine` needs nothing; `not-a-bug` tunes
   whatever check raised the item.

## Milestone review of open items

```bash
python3 claude-arsenal/scripts/proofsheet.py milestone [--out FILE]
python3 claude-arsenal/scripts/open_items.py apply EXPORT
```

`milestone` puts every open item on one page; `apply` closes each item the export
decided and prints a task line for each `fix`. Items without a verdict stay open.

## Gotchas

- **The export is the record, not the page.** Notes autosave in the person's browser
  only; nothing reaches the repository until they export and the file comes back.
- **Linked media breaks when the page moves alone.** Say so when handing over a page
  whose header reports linked media.
- **Store text is shown as plain text.** Open-item fields never render as Markdown on
  the milestone page, so write them as plain sentences.
