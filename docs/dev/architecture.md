---
name: architecture
description: Technical architecture and design decisions
metadata:
  category: development
  audience: developers
---

# Architecture Guide

## Overview

Layered architecture with clear separation:

```
Extension Infrastructure → Services → Core (Parsers/Exporters)
```

**Key principles**: Strict TypeScript, platform-agnostic core, dependency inversion, pluggable parsers/exporters.

## Architecture Layers

### Core (`src/core/`)
Platform-agnostic business logic:
- **Types**: Conversation, Message, QAPair, Parser/Exporter interfaces
- **Parsers**: BaseParser + platform implementations (ChatGPT, Claude, Gemini, DeepSeek, Grok); the content script loads only the page's own (`load-detector.ts`)
- **Exporters**: BaseExporter + format implementations (PDF, MD, TXT, JSON, DOCX, HTML)
- **Services**: FilenameService, SelectionService, ConversationStructureService,
  ClaudeApiService, GrokApiService, HtmlContentParser

### Extension (`src/extension/`)
- **Content**: Platform detection, parser initialization, export handling
- **Background**: Context menus, shortcuts, message routing
- **Popup**: Status display, quick export, settings
- **Bulk** (`bulk/`): the "Export several chats" page. It owns the run, because
  a content script does not survive navigation and the service worker may stop.
  It asks the content script for the chat list (`list_chats`), then loads each
  chat in one tab, asks for it (`export_chat_file`) and builds the file itself.
  Both only work in
  a visible tab. To support another site, add its hostname to `shared/bulk.ts`
  and its sidebar selectors to `content/chat-list.ts`. Claude's list comes from
  its API instead (`readClaudeChats` there)
- **Print** (`print/`): the print page. The content script reads the chat and
  offers it, the background opens the page (`open_print_page`), and the page
  builds the document and prints it. The chat site cannot reach it, and scripts
  in the document cannot run under the extension's content security policy
- **`build-file.ts`** turns a read chat into a file. The content script uses it
  for a single export, the two pages for theirs. Chats travel to a page through
  `shared/transfer.ts`, with their pictures already read: only the chat page has
  the site's session

### Shared (`src/shared/`)
- Constants, message types, storage wrapper

## Core Patterns

**Parser System**: BaseParser with abstract methods for platform-specific selectors and extraction. Registered parsers detect platform by URL pattern.

**Exporter System**: BaseExporter with format-specific content generation. All exporters work from structured content (paragraphs, code blocks, lists, headings, etc.).

**Structured Content Pipeline**:
```
HTML DOM → Parser → Conversation → StructuredConversation → Exporters → File
```

## Data Flows

**Export**: UI → SelectionService → FilenameService → Parser → Exporter → Download

**Parse**: Content script loads → Detect platform → Parse DOM → Build Conversation

**Messages**: Content ↔ Background ↔ Popup (`export_conversation`, `print_conversation`, `get_conversation`, `get_drift_skeleton` and others — see `src/shared/constants.ts`)

## Extension Architecture

**Content Script Lifecycle**: Script injected → Wait DOM → Detect platform → Parse → Listen for commands

**Background Script**: Context menus, keyboard shortcuts, message routing, tab tracking

## Type System

See `src/core/types/` for full definitions:
- **Conversation**: Message, QAPair, Conversation, Platform
- **Parser**: IParser interface, PlatformInfo, SelectorSet
- **Exporter**: IExporter interface, ExportFormat, ExportOptions
- **Structured Content**: Rich content types (paragraphs, code, lists, headings, etc.)

## Build & Testing

**Build**: Vite multi-browser builds (Chrome MV3, Firefox MV3), IIFE format for content scripts

**Tests**: Vitest with jsdom, fixtures in `tests/fixtures/`, TDD approach

**Output**: `dist/chrome/` and `dist/firefox/` with merged manifests

## Design Patterns

- **Template Method**: BaseParser/BaseExporter define algorithms
- **Strategy**: Interchangeable parsers/exporters selected at runtime
- **Registry**: `parserRegistry`/`exporterRegistry` `Map`s of factory functions (`src/core/parsers/index.ts`, `src/core/exporters/index.ts`)
- **Factory**: loadDetector(), getExporter(format)

## Security & Performance

**Security**: No eval(); the only network requests go to the chat provider already open in the tab — see [docs/PRIVACY.md](../PRIVACY.md). Minimal permissions, local processing only.

**Performance**: Lazy parsing, blob URLs, cached selectors, minimal content script size

**Browser Compatibility**: Chrome/Firefox MV3, direct `chrome.*` APIs (Firefox 109+ supports them; no polyfill dependency)

For implementation details, see source files in `src/`.
