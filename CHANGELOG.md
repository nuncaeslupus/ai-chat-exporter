# Changelog

All notable changes to AI Chats Exporter and Printer are recorded here.

## [Unreleased]

## [1.6.1] — 2027-01-01

### Changed

- The rating ask is easier to see: a card with a button, from your second export on, also after exporting several chats. Closing it puts it off for two weeks; closing it again ends it for good.

### Fixed

- **Exporting many ChatGPT chats no longer leaves most of them out.** ChatGPT stops opening chats for a while after many in a row. The export now waits a minute, with a countdown, and opens the same chat again.
- **Pictures you send to ChatGPT are kept**, and attached files are listed by name. A question that was only a picture no longer comes out empty.
- Gemini chats keep their title when the sidebar does not list them, and a picture you have just sent is no longer a dead link.

## [1.6.0] — 2026-12-26

### Added

- **DeepSeek.** Export and print chats from chat.deepseek.com: code, tables, formulas, Mermaid diagrams, cited web pages and attached pictures. Its chats also work in "Export several chats".
- **Grok.** Export and print chats from grok.com: code, tables, checklists, formulas, Mermaid diagrams, cited web pages, generated pictures and the pictures you attached. Its chats also work in "Export several chats".
- **Export several chats at once** (ChatGPT, Claude, Gemini, DeepSeek and Grok). Search your chat list, tick the chats you want across several searches, and get them in one ZIP with the name you choose, in any format. Chats you exported before are marked.

### Changed

- The Rate link opens Edge Add-ons for copies installed from there.
- Store screenshots in all 19 languages.
- **Claude chats are read from Claude itself first**, and from the page only when that fails. Long chats come in full, with their web sources, dates and pictures.
- **Printing opens a page of the extension**, so popup blockers no longer stop it.
- The format starts as Markdown until you choose one, everywhere.

### Fixed

- **Printing works again.** Web page, Markdown, text and JSON did not print; only PDF did.
- Notes inside exported chats follow the chosen language, and links in Word files can be clicked.
- Unticked questions no longer slip into Claude exports.
- A long ChatGPT chat list is less likely to come out short in "Export several chats".
- Several checks on page content and links are stricter.
- **Pictures in every format.** PDFs show them sharp and up to the full text width, with the caption below; Word files now contain them; Markdown and web pages hold Gemini's pictures inside the file instead of links that stopped working.
- **Gemini files and suggestions.** A question names the files attached to it, a picture's caption is short instead of its whole prompt, and "You can also:" is left out.
- Plain-text exports name an attached picture instead of printing pages of raw data.
- A ticked checklist box is no longer missing from PDF.
- **Long titles keep the date in the file name.** A very long title is cut instead of the date and time after it, in every script.
- **Hindi in PDFs.** Hindi, Marathi and other Devanagari text is drawn with its letters joined, instead of `????`. The font loads only when needed.
- **PDF labels in the interface language.** "Platform", "Exported" and the other labels printed as `????` when the interface was in a language such as Japanese or Ukrainian and the chat was in English.

## [1.5.1] — 2026-12-19

### Added

- **Claude project export.** A whole classic Claude project, with its conversations, as one document with a contents list, thread titles, cards and dates.
- **Clearer "Choose questions" list.** Each pair shows its time and the start of its answer.
- **Time in the default file name**, next to the date.

### Fixed

- Long Claude conversations load in full again (the 2026-12 scroller).
- Gemini replies with only an image are no longer treated as empty answers.

## [1.5.0] — 2026-12-16

### Added

- **Simpler popup.** Six format tiles with icons (last used preselected), Save and Print buttons, the site name in the header, and a Saved screen with the file name and a Show downloads button.
- **Sectioned Settings:** General, Saved files, Page look and About.
- **12 new languages:** Chinese (Simplified, Traditional), Japanese, Korean, Hindi, Indonesian, Vietnamese, Turkish, Ukrainian, Polish, Dutch, Portuguese (Brazil).
- **PDF text in more scripts.** Chinese, Japanese, Korean, Cyrillic, Greek and Latin Extended letters are drawn with bundled fonts loaded only when needed. Hindi, Arabic and Hebrew still show a placeholder and a warning.
- **Translated store listings** for Firefox Add-ons, pushed by the release workflow.

## [1.4.2] — 2026-12-15

### Fixed

- **ChatGPT exports only the open chat.** chatgpt.com now keeps chats opened earlier loaded but hidden, and they were exported along with the current one.
- **ChatGPT web sources export again**, and their site icons are no longer added as images (citations changed markup).
- **Gemini questions no longer export empty** on turns where Gemini marks the question text hidden from screen readers.

## [1.4.1] — 2026-12-12

### Added

- **"Rate it" ask.** After three successful exports the popup shows a highlighted "Enjoying it? Rate it" row under the Export button with a link to the review page of the store you installed from (Chrome Web Store or Firefox Add-ons). Rating or dismissing it hides it for good; the gear view keeps a permanent Rate link.

### Changed

- **PDF shows bold, italic, inline code and clickable links** inside sentences; it used to print everything as plain text with the URL in brackets.
- **Formulas read as math** in PDF, HTML and Word (sub/superscripts, Greek letters, symbols) instead of raw LaTeX. Markdown keeps the LaTeX source.
- **Fewer blank half-pages.** Long PDF code blocks split at the page end (and keep their background on every page); printed HTML lets turns, tables and lists continue on the next page.
- **Clearer PDF header**: the metadata is a readable two-column list.
- **Lighter Word tables**: thin rules and padding instead of a black grid.
- **Tracking tags (`utm_…`) are removed from exported links.**
- **Gemini Canvas exports its content** when the canvas is in Code view (Preview is a sealed frame); otherwise the export says how to include it.
- **Security lint and fuzz test.** `eslint-plugin-security` now fails the lint, and a `fast-check` fuzz test covers the HTML content parser.
- **Renamed to "AI Chats Exporter and Printer"** in the browser, the popup, and the footer and metadata of exported files, to match the store listings.
- **Quieter service-worker console.** It no longer logs every incoming message or the Claude API URLs (which carry organization and conversation ids).

### Fixed

- **Words no longer run together** around bold, italic and inline code ("Bold italic" exported as "Bolditalic").
- **ChatGPT links keep their URL** in every format; they were exported as plain text.
- **ChatGPT code blocks export once**, with their language. Each was repeated under "Artifacts", and labelled "CODE".
- **Gemini code blocks** carry their language instead of a stray "Python" line above them.
- **Generated images export again** on ChatGPT (image-only replies were dropped) and Gemini (the image was removed with its button).
- **Printed HTML wraps long code lines** instead of cutting them off at the page edge.

## [1.3.1] — 2026-11-13

### Fixed

- **ChatGPT conversations export correctly again.** chatgpt.com's November 2026 app
  shell moved the conversation into `[data-turn-key]` turns whose messages are
  `[data-content-search-unit-key]` units, which the parser did not recognise: the
  popup reported no conversation, or the export came out empty.
- **A scheduled task's result exports too.** A chat whose only content is ChatGPT's
  own answer, with no question from you, produced nothing at all.
- **Long conversations export in full.** chatgpt.com and claude.ai mount and unmount
  turns as you scroll, so an export saw only the rendered window and silently
  dropped the older messages. The export now walks the conversation first, and falls
  back to the plain parse whenever the walk would hold less than it already had.
- **A chat title containing a dot no longer truncates the filename.** "Fix main.py
  error" was saved as `Fix-main.pdf`, losing the rest of the title and the date.
- **Titles containing `$` (such as `$&` or `$$`) are kept literally** in filenames;
  control and bidi-override characters, trailing dots and Windows device names
  (`CON`, `NUL`, ...) are now cleaned out of them.
- **The popup no longer lists the previous chat** after you navigate in-app to a
  page with no conversation.
- **Claude artifacts and timestamps can survive an edited prompt or a regenerated
  answer.** When Claude's response says which branch the page is showing, messages
  are matched on that branch only; without that information nothing changes.
- **Printing Markdown keeps list numbering, task checkboxes, table spans and
  inline HTML such as `<mark>`/`<kbd>`/`<s>`.** Unknown elements are unwrapped
  instead of deleted with their text.
- **Preferences, theme and language now stay on the device** (`storage.local`), as
  the privacy policy says. Values an earlier version synced to your browser
  account are moved over once and removed from the account.
- **A failed Claude organization lookup is retried** on the next export instead of
  being remembered until the page reloads.
- **Settings saved by an older version are filled in with defaults** for options
  added since.

## [1.3.0] — 2026-09-05

### Added

- **A language setting.** The extension only ever spoke the browser's language.
  A new setting in the gear view pins one instead — for the popup _and_ for the
  exported file — defaulting to "Browser language", which is what every install
  does today. An untranslated key falls back to English rather than showing a
  raw key.
- **`pnpm probe`.** Generates a DevTools-console snippet from the selector
  modules themselves, so selector drift on a login-walled site can be diagnosed
  by whoever has the page open. Its report is match counts, class names and
  attribute names only — safe to paste into a public issue.

### Fixed

- **Claude conversations parse against the 2026 markup again.** Extraction still
  walked `div[data-test-render-count]` alone while detection had already moved to
  seven independent signals, so stripping that render-debug attribute produced an
  empty export on a page the popup reported as supported — and no drift warning,
  because the count used the old walk too. Turns now fall back to the same
  turn-level role markers detection trusts, with artifact panels excluded and
  nested matches filtered so a turn is never counted twice. Asymmetric threads
  (an unanswered turn, a regenerated one) parse correctly.
- **Claude pages are detected reliably again.** Detection required a Tailwind
  utility chain on a layout div, so any spacing tweak on claude.ai retired it and
  the popup reported the page as unsupported — the one drift a report cannot warn
  about, because no other selector is ever consulted. Detection now ORs several
  independent turn-level signals.
- **The popup no longer opens with the Export button looking half-pressed.**
  Painting the closed format menu restored focus to its chevron before anything
  had been touched, and Chrome's first programmatic focus matches
  `:focus-visible`.
- **One way back out of a submenu.** The header chevron and the footer Done
  button both did nothing but return to the parent view; Done and its footer band
  are gone.

### Changed

- **Highlighter and deep-research HTML is parsed, not assigned.** Two detached
  elements were built with `innerHTML` — inert already, since neither is ever
  inserted — and now go through `DOMParser`, which is inert by construction and
  leaves the add-on reviewers' linter nothing to flag. The sanitizer still runs
  exactly where it did.
- **The PDF library's optional dependencies are stubbed at build time.** jsPDF
  lazily imports canvg, html2canvas and dompurify from code paths this extension
  never uses; the bundler still emitted ~380 KB of chunks, one of which builds a
  `javascript:` string that the Chrome Web Store scanner flags as obfuscated code.

## [1.2.0] — 2026-07-31

The headline is **Gemini support**, a **rebuilt popup**, **complete exports of long
Claude conversations**, and a **safety net that tells you when a chat site changes
its page structure** instead of quietly exporting less.

### Added

- **Gemini support.** `gemini.google.com` is now a supported platform:
  parser, detection, artifact chips and thinking extraction, with DOM fixtures
  behind it.
- **Selector-drift safety net.** Every export is checked against what the parser
  expected. When a site changes its structure, the popup shows a non-blocking
  amber notice and offers a structural report you can hand to the developer. The
  report contains **no part of your conversation** — every piece of text is
  replaced by its character count, and you see the exact text before it is
  copied. Nothing is ever transmitted by the extension.
- **Q&A pair selection.** Choose which exchanges to export instead of all or
  nothing.
- **Export options and filename templates**, including a metadata/timestamp
  toggle and a formatted print view.
- **ChatGPT Deep Research** answers are now read out of the sandboxed frame they
  render in, instead of exporting as the screen-reader label.
- **Claude artifacts, thinking panels and web-search results** are captured.
- **Dark mode** in the popup and in exported HTML.

### Fixed

- **Long Claude conversations export completely.** claude.ai renders long chats in
  a windowed list that only ever holds a handful of exchanges, so an export could
  contain as little as one exchange out of twelve — and said only that "artifact
  contents and message times were left out". Every exchange is now recovered, and
  the warning that used to blame an edited or regenerated turn (and suggest a
  reload, which could not help) has been corrected.
- **Gemini tables export as tables.** Content nested inside a platform's custom
  elements was being flattened to plain text, which destroyed every Gemini table
  and also silently dropped code blocks and images. Fixed for every platform at
  once, not just Gemini.
- **Per-message timestamps are no longer invented.** No platform exposes a real
  time for every message, so the extension had been stamping the moment of
  export onto each one — and rendering it in UTC. Times now appear only where a
  real one exists, in your own timezone.
- **Supported pages no longer report "no conversation to export"** when the
  parser simply found nothing, and a conversation with zero exchanges no longer
  offers a normal export of nothing.
- **Export and print failures are reported as failures**, not silently as
  success.
- Code blocks survive DOCX export; syntax highlighting no longer corrupts blocks
  containing keywords; rendered maths is no longer stripped; PDF substitutes
  representable characters instead of deleting them; artifacts are no longer
  rendered twice; web-search titles and URLs survive markdown, text and DOCX.
- Q&A pairs no longer mis-pair when a message is dropped.
- The popup and exported HTML meet WCAG AA contrast; the popup has an aria-live
  region and no hardcoded English. Focus is no longer lost when the popup changes
  view, and scrollable code blocks can be reached and scrolled from the keyboard
  in both saved HTML and the print view.
- **Exported document metadata is translated.** Platform, model, export time, URL
  and the role labels were English regardless of your language in the text and
  Word formats, while the same export in Markdown, HTML or PDF was translated.
- The PDF's shaded question block now covers the whole question instead of
  stopping at the first page break, and text-format artifacts wrap to the same
  width as the rest of the export.
- The "Copy & report" button now opens a pre-filled issue instead of a blank form.
- Warnings raised while reading the page are shown instead of being discarded.
- Exported HTML no longer fetches favicons from Google, which leaked the domains
  you had visited.

### Security

- The export keyboard shortcut no longer injects the content script into whatever
  site happens to be open — injection is scoped to the platforms the extension
  declares, matching the privacy claim in the documentation.
- The ChatGPT Deep Research relay now posts its report to the ChatGPT origins only,
  instead of any listener.
- The HTML sanitizer was rebuilt as an allowlist. The previous version was a
  five-tag denylist whose URL check could be bypassed, letting a crafted link run
  script in the print preview.

### Changed

- The popup was rebuilt: larger type, one fixed-height body, a format menu, and
  submenus for content, options and filenames.
- Scraped HTML is sanitized on the re-injection paths.
- The suite now enforces its own coverage thresholds instead of ignoring them.

### Permissions

Three additions since 1.1.1, all needed for features above and all documented in
[`docs/PRIVACY.md`](docs/PRIVACY.md):

- `gemini.google.com` — Gemini support.
- `*.web-sandbox.oaiusercontent.com` — reading a ChatGPT Deep Research report,
  which renders in a sandboxed frame served from that host. Scoped to that
  subdomain, not the whole user-content domain.
- `scripting` — putting the content script back into a chat tab that was already
  open when the extension was installed or updated.

The extension still has no server and still sends none of your data anywhere.

## [1.1.1]

See the repository history for releases up to 1.1.1.
