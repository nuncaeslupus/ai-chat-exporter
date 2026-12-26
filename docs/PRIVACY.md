# Privacy Policy

_Last updated: 2026-12-23_

AI Chat Exporter is a browser extension that exports your ChatGPT, Claude,
Gemini, DeepSeek, and Grok conversations to PDF, Markdown, DOCX, HTML, TXT, and JSON. This page
explains what data it touches and where any network requests go.

**In short: your conversations never leave your browser.** We have no server,
so there is nowhere for them to go. Nobody — including us — can read, collect,
or store what you export. The rest of this page is the detail behind that.

## What we collect

Nothing. The extension has no backend, no analytics, and no telemetry. There is
no server operated by us for it to talk to, so we never see, receive, or store
your conversations or anything else about your use of the extension.

Your conversations are read from the page, turned into a file, and saved to your
computer. They are never uploaded, never transmitted to us, and never shared
with anyone.

## Local processing

Reading the page, formatting the export, and generating the output file all
happen locally in your browser. Export settings (e.g. your preferred format)
are saved with `chrome.storage`, which stays on your device.

## Network requests the extension makes

The extension sends **no requests to any third party**. It makes no request at
all while you browse; the only requests happen when you export or list your chats, and they go to
the chat provider whose page you are already on:

- **Claude conversation data.** When exporting from `claude.ai`, the extension
  calls Claude's own API
  (`https://claude.ai/api/organizations/.../chat_conversations/...`) using your
  existing logged-in session, to read the conversation: its messages,
  dates, sources, artifacts and the pictures you attached. The page itself holds
  only part of a long chat, and is read only when that call fails. This is the same request the page itself makes, it
  uses your own Claude session, and it goes only to `claude.ai`. When the page
  does not reveal which organization the conversation belongs to, the extension
  first asks `https://claude.ai/api/organizations` for your organization list
  (account membership data) to pick the right one; nothing from that response is
  stored or sent anywhere else.
- **Grok (grok.com) only.** When you export a Grok conversation, the extension asks
  Grok's own API (`grok.com/rest/app-chat/`) for that conversation, with your
  existing logged-in session: the pages an answer cites, the source of its
  diagrams and the message times are not on the page. Pictures you attached
  or Grok made are read from `assets.grok.com` with the same session, as Grok serves them to you
  only, and are put inside the exported file.
- Exports from ChatGPT, Gemini and DeepSeek make no API call at all.
- **Several chats at once.** "Export several chats" reads your chat titles, by
  scrolling the site's own sidebar on ChatGPT, Gemini and DeepSeek, and by asking
  the site's own API for your chat list on Claude and Grok, with your existing session. Then it
  opens each chat you picked in a tab, as you would. The site receives those
  requests and nothing else. Of the API's answer only the ids and titles are
  used. The titles are not stored. The ids of the chats you exported are kept in
  `chrome.storage`, on
  your device, so the page can mark them as exported before.
- **Images already in the conversation.** If your conversation contains images
  (uploads, generated images, images in the assistant's reply), a **PDF** or
  **DOCX** export and a print download them from wherever the chat page already
  loads them from — the provider's own servers — so they can embed them. The
  request is made without your cookies (anonymous cross-origin), so an image the
  host only serves to a logged-in session, or without CORS headers, is left out.
  This happens while you are on that page.

## What the exported files do when you open them

- **PDF** and **DOCX** embed the images they can read. **TXT** replaces
  images with a text placeholder, and **JSON** records their URLs as plain data, except as said next.
  None of these four fetch anything when you open them.
- **Pictures you attached in Claude or Grok, and those Grok made,** are readable only with your session, so the
  extension fetches them with it and puts the picture itself in the **HTML**,
  **Markdown** and **JSON** file. Anyone you give the file to can see it, also
  after you sign out.
- **HTML** and **Markdown** exports reference other conversation images by their
  original URL rather than embedding them, so opening one asks the provider's
  servers for those images. Those URLs are usually session-scoped, which means
  the images typically fail to load once you are signed out. No other resource
  is requested: the exported HTML has no external stylesheet, script, web font,
  or tracking pixel, and its styling and code highlighting are inlined.
- **Generated video and audio** (Gemini's "Create video" / "Create music") are
  never downloaded or embedded — no export format bundles the clip itself. The
  **HTML** export puts a player in the page pointing at the original URL, so
  pressing play asks the provider's servers for it; **PDF**, **DOCX**, **TXT**
  and **Markdown** only write a labelled link, and **JSON** records the URL as
  plain data. Like image URLs, these are usually session-scoped and typically
  stop working once you are signed out.
- **Web-search citations** are exported as the link, the page title, and the
  domain only. Citation favicons are deliberately dropped rather than carried
  into the export, because chat pages serve them from third-party icon services
  and keeping them would tell that service which sources you exported — and
  reveal your IP address — every time the file was opened.

## Permissions

The extension requests `activeTab`, `storage`, `contextMenus`, and `scripting`,
plus host access limited to `chat.openai.com`, `chatgpt.com`, `claude.ai`,
`gemini.google.com`, `chat.deepseek.com`, `grok.com`, and `*.web-sandbox.oaiusercontent.com`. It cannot read
any other site. The pictures of a conversation are the one thing it loads from
elsewhere: from the address the chat page itself uses (see above).

`scripting` is used for one thing: putting the content script back into a chat
tab that was already open when the extension was installed, updated or reloaded.
It is bounded by the same hosts — there is no site it can reach that it could
not already read.

`*.web-sandbox.oaiusercontent.com` exists for one narrow purpose: a ChatGPT
Deep Research answer (and any sibling "connector" widget) renders in a
sandboxed `<iframe>` served from that host, cross-origin from `chatgpt.com`
itself — without this permission the extension cannot read a single character
of the report, and the export would only be able to name the widget instead of
including its content. The host is scoped to the `web-sandbox` subdomain
specifically, not all of `oaiusercontent.com` (which also serves your uploaded
files) — the extension has no access to that broader domain. The only thing
read from this frame is the report text it already rendered for you to look
at; nothing is read from any other frame on that host, and nothing from this
frame is sent anywhere except into the export file building locally in your
browser.

## Questions

Open an issue at
https://github.com/nuncaeslupus/ai-chat-exporter/issues.
