---
name: export-quality-checklist
description: Rules every export must meet, how each is tested, and the manual live-check routine
metadata:
  category: development
  audience: developers
---

# Export quality checklist

What "an export works" means, rule by rule. Each rule names how it is checked:
**auto** (runs in `pnpm test`), **render** (needs a renderer, run by
`tmp`-style audit scripts or by eye), or **live** (needs a signed-in browser).

Fixtures used by automated checks must be synthetic or scrubbed. Never commit a
real conversation, a real account name, e-mail, avatar or URL id.

## Fidelity: nothing lost, nothing added

| #   | Rule                                                                                           | Check                                             |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| F1  | Every word the chat showed in an answer reaches md, txt, html, docx, json                      | auto: `tests/integration/export-fidelity.test.ts` |
| F2  | Words separated on the page stay separated (`<b>Bold</b> <em>italic</em>` is not "Bolditalic") | auto: same suite + `html-content-parser.test.ts`  |
| F3  | A link keeps its URL, also when wrapped in a span or citation pill                             | auto: `html-content-parser.test.ts`               |
| F4  | A code block is exported once (not again under "Artifacts") and with its language              | auto: export-fidelity F4, `chatgpt.test.ts`       |
| F5  | No untranslated message key (`metadataFieldModel`) in any output                               | auto: export-fidelity F5                          |
| F6  | Tables keep every row and column, header row first                                             | auto: `gemini-table-fidelity.test.ts`             |
| F7  | Images: present, in place, not broken (data URL or reachable)                                  | auto (exporters) + live                           |
| F8  | Math keeps its LaTeX source (md) or renders (html/pdf/docx)                                    | auto for source; rendering is a known gap         |
| F9  | Questions with no text (scheduled tasks) and answers with no text (images only) still export   | auto: parser suites                               |
| F10 | Deep research, citations, web-search results, canvases/artifacts are exported                  | auto per fixture + live                           |
| F11 | Long, virtualised chats export every turn (scroll-to-load)                                     | auto: `scroll-to-load` tests + live               |

## Layout: readable, no gaps, no jumps

| #   | Rule                                                                              | Check                             |
| --- | --------------------------------------------------------------------------------- | --------------------------------- |
| L1  | No line of code or text is cut off at the page edge (print wraps long lines)      | auto: html print CSS test; render |
| L2  | No page is left more than ~40% empty except before a block taller than that space | render                            |
| L3  | A heading or a code-language tag never ends a page alone                          | render                            |
| L4  | User and assistant turns are visually distinct in every format                    | render                            |
| L5  | Code: monospace, muted background, language tag (none when unknown)               | auto + render                     |
| L6  | Body text 10–11 pt in PDF/DOCX; metadata clearly smaller                          | render                            |
| L7  | Dark-mode HTML has contrast ≥ 4.5:1                                               | auto: `tests/unit/accessibility`  |

## Per-provider conversation types to cover

Keep one synthetic fixture per type. Missing types are work to do.

| Provider | Type                                                                                      | Fixture |
| -------- | ----------------------------------------------------------------------------------------- | ------- |
| ChatGPT  | plain chat, formatting showcase, long code                                                | yes     |
| ChatGPT  | code artifacts, SVG (Canvas retired 2026-12)                                              | yes     |
| ChatGPT  | citations / web search (2026-12 citation anchors), deep research, hidden cached chats     | yes     |
| ChatGPT  | scheduled task, 2026-11 app shell                                                         | yes     |
| ChatGPT  | image generation, image-only reply (2026-12)                                              | yes     |
| ChatGPT  | project chat (same DOM as a normal chat, /g/g-p-…/c/… URL)                                | yes     |
| ChatGPT  | edited question (2026-12: "See versions" button, only the current version in the DOM)     | yes     |
| ChatGPT  | uploaded picture and file, question that is only a picture (2026-12)                      | yes     |
| ChatGPT  | Space pages, shared link                                                                  | **no**  |
| ChatGPT  | built-in browser and cloud-file edits in chat (Chat + Work merged, 2026-12-14)            | **no**  |
| ChatGPT  | voice turns with video / screen sharing (Live 1.2, 2026-12-18)                            | **no**  |
| ChatGPT  | generated sound: effects, music, speech in Work (paid plans, 2026-12-23)                  | **no**  |
| Claude   | plain chat, artifact panel                                                                | yes     |
| Claude   | project chat, research, file/image upload, extended thinking, edited message, shared link | **no**  |
| Claude   | Claude Design inside a chat (2026-12-14)                                                  | **no**  |
| Claude   | Sheets, Whiteboards, Motion built inside a chat (GA 2026-12-17)                           | **no**  |
| Claude   | images returned by MCP connector tools, files moved via connectors (2026-12-18)           | **no**  |
| Claude   | browser tasks in chat: cloud browser, secure PIN/API-key form, 2FA approval (2026-12-18)  | **no**  |
| Claude   | 3D Builds: 3D model designed inside a chat (beta, 2026-12-21)                             | **no**  |
| Claude   | messages between projects in a project's chat (beta, 2026-12-22)                          | **no**  |
| Gemini   | plain chat, table, deep research, aria-hidden question (2026-12)                          | yes     |
| Gemini   | image generation (2026-12)                                                                | yes     |
| Gemini   | canvas (2026-12; content only when left in Code view)                                     | yes     |
| Gemini   | uploaded picture and file (2026-12)                                                       | yes     |
| Gemini   | Skills (formerly Gems), Notebooks, shared link                                            | **no**  |
| Gemini   | Gemini Live voice turns inside a chat (2026-12)                                           | **no**  |
| Gemini   | Tasks handed off from a chat (Spark merged into chat, Chat/Task switch, 2026-12)          | **no**  |
| DeepSeek | formatting, code, diagram, formulas, web search, attached file and picture (2026-12)      | yes     |
| DeepSeek | answer stopped midway or while reasoning, question that is only a file (2026-12)          | yes     |
| DeepSeek | edited question, shared link                                                              | **no**  |
| DeepSeek | answer that ended in a server error, with no action bar (may stop the scroll pass)        | **no**  |
| Grok     | formatting, checklist, code, diagram, formulas, web search, generated picture (2026-12)   | yes     |
| Grok     | attached file and picture, answer stopped before it began (2026-12)                       | yes     |
| Grok     | answer stopped midway (read right live, 2026-12-23)                                       | **no**  |
| Grok     | edited question, regenerated answer, project chat, shared link, video, files Grok makes   | **no**  |

## Daily run: close one gap

Every daily health-check run, after the checks, picks one type marked **no**
above (ChatGPT or Gemini first, since Claude can't be scripted from the
browser), opens or creates an "ACE test" chat of that type, and ships a
synthetic fixture + test (and the parser fix if needed) that flips the row to
yes. If a type can't be done (not on the account, needs the user), note why in
its row and pick another.

## Live routine (monthly, or when a provider ships a redesign)

1. Build (`pnpm build`) and load `dist/chrome` unpacked.
2. On each provider, open one conversation of every type in the table above.
3. Export each to every format; check F1–F11 and L1–L6 by eye against the page.
4. For each failure, capture the DOM with the `parser-generator` skill, scrub it to
   synthetic text, add it as a fixture, then fix and add a test.
5. Run `pnpm probe` (selector health) and file anything it flags.
