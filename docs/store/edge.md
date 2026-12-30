# Submitting to Microsoft Edge Add-ons

Edge takes the Chrome zip unchanged. Texts come from the files below; none of them may
name another browser (Edge policy 1.1.2), and today none does. A link needs a space on each
side: Edge reads a full-width bracket after it as part of the link and refuses the text.

## Before the first submission (owner)

1. Register at https://partner.microsoft.com/dashboard/microsoftedge/public/login with a
   Microsoft account, as an individual. It is free.
2. **Create new extension** and upload `ai-chat-exporter-v{VERSION}-chrome.zip`.

## Fields

| Page | Field | Value |
|---|---|---|
| Availability | Visibility, markets | Public, all markets |
| Properties | Category | Productivity |
| Properties | Website, support | as in `listing.md` § Identity |
| Privacy | Single purpose, permissions, remote code (No), data usage, privacy policy link | as in `listing.md` |
| Privacy | The three "I certify" statements | the owner ticks them; Publish stays off until then |
| Store listing | Languages | the 19 in the package |
| Store listing | Description (250 to 10,000 characters) | `docs/store-listings/chrome-description/<locale>.txt` |
| Store listing | Video | the YouTube link used on the Chrome Web Store |
| Store listing | Logo (300x300) | `docs/store-listings/edge/logo-300.png`, then **Duplicate** to every language |
| Store listing | Small tile 440x280, large tile 1400x560 | `store/` on the `demo` branch |
| Store listing | Screenshots (up to 6, 1280x800) | `docs/store-listings/screenshots/<locale>/` |

`scripts/edge-listing.mjs` (usage at its top) does the Store listing rows and the search
terms in all 19 languages, saving drafts. The other pages, the certification statements and
**Publish** stay manual.

## Search terms (at most 7, 30 characters each, 21 words in all)

```
export chat
save conversation
print chat
chat to PDF
chat to Word
chat to Markdown
AI chat backup
```

## Notes for certification

For the reviewers, if Edge asks for them (the draft pages had no field on 23 Dec 2026).

```
Network use: the extension has no backend and no analytics. The only requests go to the
chat site the user is already on: on claude.ai and grok.com it calls the site's own API with
the user's own session to read the conversation and list the chats; it also downloads images
that the chat already shows. No remote code is loaded.

Permissions: activeTab, storage, contextMenus, scripting, and host access to
chat.openai.com, chatgpt.com, claude.ai, gemini.google.com, chat.deepseek.com, grok.com and
*.web-sandbox.oaiusercontent.com (the sandboxed frame that holds ChatGPT Deep Research
reports).

To test: sign in to any of the five chat sites (a free account is enough), open a
conversation, click the toolbar icon, choose a format and press Save.
```

## After it is published

1. In Partner Center, **Publish API**: enable it and create an API key.
2. Add the repository secrets `EDGE_PRODUCT_ID` (`839a8af8-d0e1-40e0-9b8d-0085ad347621`, not
   the store id), `EDGE_CLIENT_ID` and `EDGE_API_KEY`. The release workflow then submits
   every new version.
3. Add the store link to the README.
