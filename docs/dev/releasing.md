---
name: releasing
description: Complete process for releasing new versions
metadata:
  category: development
  audience: developers
---

# Release Process

## Quick Release Steps

### 1. Update Version Numbers

Update version in **both** files (must match):

- `package.json` - `"version": "1.1.2"`
- `manifests/manifest.base.json` - `"version": "1.1.2"`

Follow semantic versioning (MAJOR.MINOR.PATCH):

- **MAJOR**: Breaking changes, new platform support
- **MINOR**: New features, non-breaking changes
- **PATCH**: Bug fixes

### 2. Build and Package

```bash
pnpm build && pnpm package:all
```

Creates in `dist/`:

- `ai-chat-exporter-v{VERSION}-chrome.zip` - Chrome extension
- `ai-chat-exporter-v{VERSION}-firefox.zip` - Firefox extension
- `ai-chat-exporter-v{VERSION}-source.zip` - Source code (for Firefox review)

### 3. Create Store Listings

Create in `docs/store-listings/`:

- `chrome-web-store-v{VERSION}.txt` (plain text, no markdown)
- `firefox-addons-v{VERSION}.txt` (plain text, no markdown)

**Copy the previous version's file verbatim and change only three things**: the
version on line 1, the "What's New" block, and the "Version History" list. The
shipped texts are a reviewed baseline — do not reword, expand or "improve" the
rest of them.

### Keyword density — the #1 reason this extension gets rejected

Read this before touching a word of a listing. It is the most common rejection
we get, it has cost multiple review rounds, and it is now enforced:

```bash
node build/check-release.cjs keywords
```

CI runs it too. It fails on the two shapes that have actually been rejected.

**v1.3.0 was refused on 2026-09-06** — violation "Yellow Argon", _Spam and
Placement in the Store_, "excessive keywords in the item's description" — and
the reviewer quoted this back verbatim:

```
• PDF - Paginated documents with page numbers, code highlighting and embedded images
• Markdown - Clean, readable text with full formatting support
• Word - Microsoft Word documents with proper structure
• HTML, JSON, Plain text
```

Nothing about that is unusual prose, which is the trap: it reads as a feature
list to us and as a keyword list to the reviewer. The rules:

- **Never open a bullet with a format name and then describe it.** That
  enumerate-and-expand shape is the one that gets quoted back. Describe the
  capability instead: "Six formats to choose from, including PDF, Markdown and
  Word".
- **No format name more than four times in the whole description.** The store
  counts the file as a whole, not per section, so a mention added in one place
  can tip a listing that was fine.

Measured across every listing this project has shipped — which is where those
rules come from, rather than taste:

| listing | total format mentions    | most-used name | enumerate bullets | outcome      |
| ------- | ------------------------ | -------------- | ----------------- | ------------ |
| v1.0.0  | 7                        | 3×             | 0                 | accepted     |
| v1.1.0  | 14                       | —              | 3                 |              |
| v1.1.1  | 16                       | —              | 3                 |              |
| v1.2.0  | 17                       | 5×             | 3                 |              |
| v1.3.0  | (carried v1.2.0's block) |                |                   | **rejected** |

The per-format bullet list entered in v1.1.0 and grew from there. **v1.0.0 is
the shape known to pass**: one inline phrase, "Export to PDF, Markdown, Word and
other formats" — naming three and saying "and other formats" for the rest,
rather than enumerating all six. Copy that shape.

- **Use friendly names** — "Word", not "DOCX".
- **Never add format keywords while editing a listing for other reasons.**

A rejection on description text does **not** need a new package: fix the
listing, resubmit the same version.

## Pre-Release Checklist

- [ ] All tests passing: `pnpm test:run`
- [ ] Code validated: `pnpm validate`
- [ ] Version bumped in both files
- [ ] Store listing files created
- [ ] Tested both packages in browsers

## Publishing

**One approval (preferred):** after the release PR merges, run the **release**
workflow (Actions > release > Run workflow, on `main`). It has two jobs:

1. **build** runs the tests, builds the zips and signs them (a `.sigstore.json` next
   to each one). It holds no store secrets and cannot write to the repository.
2. **publish** waits until the owner approves it, then creates the `v{VERSION}` tag and
   GitHub release (notes from the CHANGELOG section), uploads and submits to the Chrome
   Web Store (`build/cws-publish.cjs`, secret `CWS_SERVICE_ACCOUNT_JSON`) and submits to
   Firefox Add-ons (`web-ext` from `build/publish-tools`, secrets `AMO_JWT_ISSUER` /
   `AMO_JWT_SECRET`).

**Approval** is the GitHub environment `store-release` with the owner as required
reviewer (Settings > Environments). GitHub sends the owner a notification; one click on
"Review deployments" approves all stores at once. Without that reviewer the build job
stops at its first step.

**If a store fails**, the others still go ahead. Use "Re-run failed jobs" (never a new
run: the version is already tagged). It submits to every store again, so one that
already has the version is expected to refuse it: check that this is the error shown.

**What the approval does not cover:** the store secrets are repository secrets, shared
with `store-status.yml` and `amo-previews.yml`, so a workflow on any branch can read
them. To close that, move them to environments limited to `main`.

The store listings are not part of it: for Chrome run
`scripts/cws-listing.mjs` (step 3 below), for Firefox paste the text in the
dashboard. The manual steps below remain the fallback.

### Chrome Web Store

1. Go to [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devcenter/dashboard)
2. Upload `dist/ai-chat-exporter-v{VERSION}-chrome.zip`
3. Update the listing in every language with `scripts/cws-listing.mjs` (usage at its top): it
   fills each language's Description from `docs/store-listings/chrome-description/<locale>.txt`
   and its screenshots from `docs/store-listings/screenshots/<locale>/` (all 19; `make store-screenshots`
   draws them),
   saving drafts. `--global` also replaces the promo tiles from `demo/build/store/`. It needs a
   Chrome you started with `--remote-debugging-port=9222` and signed in to by hand.
4. Submit for review (1-3 business days)

### Edge Add-ons

The same zip as Chrome. The first submission is made by hand: `docs/store/edge.md`.
After it, the release workflow submits updates (`build/edge-publish.cjs`, secrets
`EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, `EDGE_API_KEY`) and skips Edge while they are missing.
That API cannot edit the listing: update it in every language with `scripts/edge-listing.mjs`,
which saves drafts and needs the same signed-in Chrome as `scripts/cws-listing.mjs`.

### Firefox Add-ons

1. Go to [Firefox Add-on Developer Hub](https://addons.mozilla.org/developers/)
2. Upload `dist/ai-chat-exporter-v{VERSION}-firefox.zip`
3. Upload `dist/ai-chat-exporter-v{VERSION}-source.zip` when prompted
4. Fill in metadata from `docs/store-listings/firefox-addons-v{VERSION}.txt`
5. Submit for review (1-7 days)

**Note**: Firefox reviewers need build instructions to reproduce
`dist/chrome`/`dist/firefox` from source. `BUILD_INSTRUCTIONS.md` at the repo
root ships in the source zip and covers this (see also
[building.md](building.md) for the full development workflow).

## Post-Release

### Tag Release in Git

```bash
VERSION=$(node -p "require('./package.json').version")
git tag v${VERSION}
git push origin v${VERSION}
```

### Create GitHub Release

1. Go to https://github.com/nuncaeslupus/ai-chat-exporter/releases
2. Draft new release with tag `v{VERSION}`
3. Describe changes
4. Attach three packages (a release made by hand is not signed)
5. Publish

## Troubleshooting

**Firefox source validation fails**: Test the build steps in [building.md](building.md) on a clean machine (`pnpm install && pnpm build`)

**Store listing rejected**: Use concise format lists, friendly names ("Word" not "DOCX")

**Chrome Web Store flags obfuscated code ("Red Titanium")**: this was jsPDF's
optional dependencies (canvg, html2canvas, dompurify), which it lazily imports
from code paths we never use. The bundler still emitted them, and canvg's
inlined core-js builds the string `"java" + "script" + ":"`, which the review
scanner flags. `build/jspdf-optional-stub.js` aliases all three away at build
time. **Do not remove that alias or restore the full jsPDF dependency set** to
"fix" a bundling error — the ~380 KB it drops is dead weight, and bringing it
back re-triggers the flag. If a future code path genuinely needs one of them,
the stub throws a named error rather than failing silently.
