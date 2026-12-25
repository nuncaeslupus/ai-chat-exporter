/**
 * Background service worker for AI Chat Exporter extension
 * Handles background tasks and extension lifecycle events
 */

import { EXTENSION_NAME, FALLBACK_EXPORT_FORMAT, MESSAGE_TYPES } from '../../shared/constants';
import { StorageService } from '../../shared/storage';
import {
  createMessage,
  type ExportConversationMessage,
  type PrintConversationMessage,
  type MessageResponse,
} from '../../shared/messages';
import type { ExportFormat } from '../../core/types';
import { toChannelPage } from '../../core/services/claude-channel-service';
import { CLAUDE_CHATS_PER_PAGE } from '../../shared/bulk';
import {
  DEEP_RESEARCH_FRAME_ORIGIN_RE,
  isFrameReportMessage,
} from '../../shared/deep-research-relay';
import { SUPPORTED_URL_PATTERNS } from '../../shared/sites';
import { sendTabMessage } from '../../shared/tab-messaging';
import {
  isApiList,
  toClaudeChatNames,
  toClaudeProjectSummary,
  type ClaudeChatName,
  type ClaudeProjectSummary,
} from '../../core/services/claude-project-service';

/**
 * Extension installation handler
 */
chrome.runtime.onInstalled.addListener((details) => {
  console.log(`[${EXTENSION_NAME}] Extension installed/updated`, details);

  // Compared as a string, not via chrome.runtime.OnInstalledReason: Firefox does
  // not expose that enum object at runtime.
  const reason: string = details.reason;

  if (reason === 'install') {
    // First time installation
    console.log(`[${EXTENSION_NAME}] First time installation`);
  } else if (reason === 'update') {
    // Extension updated
    console.log(
      `[${EXTENSION_NAME}] Extension updated to version ${chrome.runtime.getManifest().version}`
    );
  }
});

/**
 * Extension startup handler
 */
chrome.runtime.onStartup.addListener(() => {
  console.log(`[${EXTENSION_NAME}] Extension started`);
  // Recreate context menus on startup
  createContextMenus();
});

/**
 * Message handler for communication between components
 */
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) {
    return false;
  }
  if (isClaudeRequest(message) && !isClaudePage(sender)) {
    sendResponse({ success: false, error: 'Request not available here' });
    return false;
  }

  // An embedded report on its way to the page around it
  if (isFrameReportMessage(message)) {
    if (sender.tab?.id !== undefined && isReportFrame(sender)) {
      chrome.tabs.sendMessage(sender.tab.id, message, { frameId: 0 }).catch(() => undefined);
    }
    return false;
  }

  if ((message as { type?: unknown } | null)?.type === MESSAGE_TYPES.OPEN_PRINT_PAGE) {
    openPrintPage((message as { chat?: unknown }).chat, sender.tab).then(
      () => {
        sendResponse({ success: true });
      },
      (error: unknown) => {
        console.error(`[${EXTENSION_NAME}] Could not open the print page:`, error);
        sendResponse({ success: false, error: 'statusPrintFailed' });
      }
    );
    return true;
  }

  // Handle Claude API data fetch
  if (isClaudeApiFetchMessage(message)) {
    handleClaudeApiFetch(message.data)
      .then((data) => {
        sendResponse({ success: true, data });
      })
      .catch((error) => {
        console.error(`[${EXTENSION_NAME}] Claude API fetch failed:`, error);
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      });
    return true; // Keep channel open for async response
  }

  // Handle Claude organizations fetch (used to discover the org ID instead of
  // scraping the page for it — see claude-api-service.ts)
  if (isClaudeOrganizationsFetchMessage(message)) {
    handleClaudeOrganizationsFetch()
      .then((data) => {
        sendResponse({ success: true, data });
      })
      .catch((error) => {
        console.error(`[${EXTENSION_NAME}] Claude organizations fetch failed:`, error);
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      });
    return true; // Keep channel open for async response
  }

  if (isClaudeChannelFetchMessage(message)) {
    handleClaudeChannelFetch(message.data)
      .then((data) => {
        sendResponse({ success: true, data });
      })
      .catch((error) => {
        console.error(`[${EXTENSION_NAME}] Claude channel fetch failed:`, error);
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      });
    return true; // Keep channel open for async response
  }

  if (isClaudeProjectFetchMessage(message)) {
    handleClaudeProjectFetch(message.data)
      .then((data) => {
        sendResponse({ success: true, data });
      })
      .catch((error) => {
        console.error(`[${EXTENSION_NAME}] Claude project fetch failed:`, error);
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      });
    return true; // Keep channel open for async response
  }

  if (isClaudeChatsFetchMessage(message)) {
    handleClaudeChatsFetch(message.data)
      .then((data) => {
        sendResponse({ success: true, data });
      })
      .catch((error) => {
        console.error(`[${EXTENSION_NAME}] Claude chat list fetch failed:`, error);
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      });
    return true; // Keep channel open for async response
  }

  // One of the requests above, but malformed.
  if (isClaudeRequest(message)) {
    sendResponse({ success: false, error: 'Invalid request' });
    return false;
  }

  // Not for the background script: no answer, so a listener elsewhere can give one.
  return false;
});

const CLAUDE_ORIGIN = 'https://claude.ai';

/** Every `fetch_claude_*` request; a new one is covered without a second edit. */
function isClaudeRequest(message: unknown): boolean {
  const type = (message as { type?: unknown } | null)?.type;
  return typeof type === 'string' && type.startsWith('fetch_claude_');
}

/**
 * Claude requests are only ever made by the content script in the top frame of
 * a claude.ai tab. `sender` is filled in by the browser, not by the message.
 */
function isClaudePage(sender: chrome.runtime.MessageSender): boolean {
  if (!sender.tab || sender.frameId !== 0) {
    return false;
  }
  return senderOrigin(sender) === CLAUDE_ORIGIN;
}

function isReportFrame(sender: chrome.runtime.MessageSender): boolean {
  return DEEP_RESEARCH_FRAME_ORIGIN_RE.test(senderOrigin(sender) ?? '');
}

/** The address stands in where the browser gives no origin. */
function senderOrigin({ origin, url }: chrome.runtime.MessageSender): string | undefined {
  return origin ?? (url ? new URL(url).origin : undefined);
}

interface ClaudeApiFetchMessage {
  type: 'fetch_claude_api_data';
  data: { organizationId: string; conversationId: string };
}

/**
 * SEC-1 (low): `organizationId` can come straight off `window.location.search`
 * (claude-api-service.ts's `orgIdParam`) with no UUID check, unlike every
 * other source. This is the trust boundary the value crosses into a
 * credentialed `claude.ai` fetch (`handleClaudeApiFetch` below), so both ids
 * are validated here rather than trusting the message shape.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isClaudeApiFetchMessage(message: unknown): message is ClaudeApiFetchMessage {
  if (
    typeof message !== 'object' ||
    message === null ||
    (message as { type?: unknown }).type !== 'fetch_claude_api_data'
  ) {
    return false;
  }
  const data = (message as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const { organizationId, conversationId } = data as {
    organizationId?: unknown;
    conversationId?: unknown;
  };
  return (
    typeof organizationId === 'string' &&
    UUID_RE.test(organizationId) &&
    typeof conversationId === 'string' &&
    UUID_RE.test(conversationId)
  );
}

interface ClaudeOrganizationsFetchMessage {
  type: 'fetch_claude_organizations';
}

function isClaudeOrganizationsFetchMessage(
  message: unknown
): message is ClaudeOrganizationsFetchMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'fetch_claude_organizations'
  );
}

/**
 * Give up on a Claude request after this long: the page reads nothing else
 * while it waits. Generous, because a long chat can be many megabytes.
 */
const CLAUDE_TIMEOUT_MS = 60_000;

/**
 * Fetch Claude conversation data from API
 */
async function handleClaudeApiFetch(request: {
  organizationId: string;
  conversationId: string;
}): Promise<unknown> {
  const { organizationId, conversationId } = request;

  const apiUrl = `https://claude.ai/api/organizations/${organizationId}/chat_conversations/${conversationId}?tree=True&rendering_mode=messages&render_all_tools=true&consistency=strong`;

  try {
    const response = await fetch(apiUrl, {
      method: 'GET',
      credentials: 'include', // Include cookies for authentication
      signal: AbortSignal.timeout(CLAUDE_TIMEOUT_MS),
      headers: {
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`API request failed: ${response.status} ${response.statusText}`);
    }

    const data: unknown = await response.json();
    console.log(`[${EXTENSION_NAME}] Claude API response received`);

    return data;
  } catch (error) {
    console.error(`[${EXTENSION_NAME}] Claude API fetch error:`, error);
    throw error;
  }
}

/**
 * Fetch the signed-in user's Claude organizations. Used to discover the
 * organization ID directly from the API instead of scraping it out of the
 * page — see `ClaudeApiService.resolveOrganizationIdViaApi`.
 *
 * ponytail: never logs or returns anything from the response beyond the raw
 * JSON needed by the caller — this is account data.
 */
async function handleClaudeOrganizationsFetch(): Promise<unknown> {
  const apiUrl = 'https://claude.ai/api/organizations';

  try {
    const response = await fetch(apiUrl, {
      method: 'GET',
      credentials: 'include', // Include cookies for authentication
      signal: AbortSignal.timeout(CLAUDE_TIMEOUT_MS),
      headers: {
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`API request failed: ${response.status} ${response.statusText}`);
    }

    const data: unknown = await response.json();
    console.log(`[${EXTENSION_NAME}] Claude organizations response received`);

    return data;
  } catch (error) {
    console.error(`[${EXTENSION_NAME}] Claude organizations fetch error:`, error);
    throw error;
  }
}

interface ClaudeProjectFetchMessage {
  type: 'fetch_claude_project';
  data: { organizationId: string; projectId: string };
}

function isClaudeProjectFetchMessage(message: unknown): message is ClaudeProjectFetchMessage {
  if (
    typeof message !== 'object' ||
    message === null ||
    (message as { type?: unknown }).type !== 'fetch_claude_project'
  ) {
    return false;
  }
  const data = (message as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const { organizationId, projectId } = data as { organizationId?: unknown; projectId?: unknown };
  return (
    typeof organizationId === 'string' &&
    UUID_RE.test(organizationId) &&
    typeof projectId === 'string' &&
    UUID_RE.test(projectId)
  );
}

interface ClaudeChannelFetchMessage {
  type: 'fetch_claude_channel';
  /**
   * `threadId` absent: the main timeline (`roots`: only its thread roots).
   * `name` asks for the channel's name instead.
   */
  data: { channelId: string; threadId?: string; cursor?: string; name?: boolean; roots?: boolean };
}

const CHANNEL_ID_RE = /^chan_[A-Za-z0-9]+$/;
const THREAD_ID_RE = /^cmsg_[A-Za-z0-9]+$/;

function isClaudeChannelFetchMessage(message: unknown): message is ClaudeChannelFetchMessage {
  if (
    typeof message !== 'object' ||
    message === null ||
    (message as { type?: unknown }).type !== 'fetch_claude_channel'
  ) {
    return false;
  }
  const data = (message as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) return false;
  const { channelId, threadId, cursor } = data as Record<string, unknown>;
  return (
    typeof channelId === 'string' &&
    CHANNEL_ID_RE.test(channelId) &&
    (threadId === undefined || (typeof threadId === 'string' && THREAD_ID_RE.test(threadId))) &&
    (cursor === undefined || typeof cursor === 'string')
  );
}

/**
 * A new-style Claude project (a "channel"): its name, or one page of its main
 * timeline, its thread roots, or one thread. Account and session ids are
 * dropped here and never reach the page.
 */
async function handleClaudeChannelFetch(
  request: ClaudeChannelFetchMessage['data']
): Promise<unknown> {
  const base = `https://claude.ai/v1/code/channels/${request.channelId}`;
  // The /v1/code API refuses a request without it (400, probed 2026-12-18).
  const headers = { 'anthropic-version': '2023-06-01' };
  if (request.name) {
    const { channel } = (await getClaudeJson(base, headers)) as { channel?: { name?: unknown } };
    return { name: typeof channel?.name === 'string' ? channel.name : '' };
  }
  const params = new URLSearchParams({ limit: '200' });
  if (request.cursor) params.set('cursor', request.cursor);
  const path = request.threadId ? `threads/${request.threadId}` : 'timeline';
  if (request.roots) params.set('thread_roots_only', 'true');
  return toChannelPage(await getClaudeJson(`${base}/${path}?${params.toString()}`, headers));
}

async function getClaudeJson(
  url: string,
  extraHeaders: Record<string, string> = {}
): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET',
    credentials: 'include',
    signal: AbortSignal.timeout(CLAUDE_TIMEOUT_MS),
    headers: { Accept: 'application/json', ...extraHeaders },
  });
  if (!response.ok) {
    throw new Error(`API request failed: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

/**
 * A classic Claude project: its name, instructions, chat list and knowledge
 * file names. Knowledge file *contents* are dropped here and never leave the
 * worker -- the export lists them by name only.
 */
async function handleClaudeProjectFetch(request: {
  organizationId: string;
  projectId: string;
}): Promise<ClaudeProjectSummary> {
  const base = `https://claude.ai/api/organizations/${request.organizationId}/projects/${request.projectId}`;
  const [project, conversations, docs, files] = await Promise.all([
    getClaudeJson(base),
    getClaudeJson(`${base}/conversations`),
    getClaudeJson(`${base}/docs`).catch(() => []),
    getClaudeJson(`${base}/files`).catch(() => []),
  ]);
  return toClaudeProjectSummary(project, conversations, docs, files);
}

interface ClaudeChatsFetchMessage {
  type: 'fetch_claude_chats';
  data: { organizationId: string; offset: number };
}

function isClaudeChatsFetchMessage(message: unknown): message is ClaudeChatsFetchMessage {
  if (
    typeof message !== 'object' ||
    message === null ||
    (message as { type?: unknown }).type !== 'fetch_claude_chats'
  ) {
    return false;
  }
  const data = (message as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) return false;
  const { organizationId, offset } = data as { organizationId?: unknown; offset?: unknown };
  return (
    typeof organizationId === 'string' &&
    UUID_RE.test(organizationId) &&
    Number.isSafeInteger(offset) &&
    (offset as number) >= 0
  );
}

/** One page of the account's chats. Only ids and names leave the worker. */
async function handleClaudeChatsFetch(
  request: ClaudeChatsFetchMessage['data']
): Promise<ClaudeChatName[]> {
  const params = new URLSearchParams({
    limit: String(CLAUDE_CHATS_PER_PAGE),
    offset: String(request.offset),
  });
  const answer = await getClaudeJson(
    `https://claude.ai/api/organizations/${request.organizationId}/chat_conversations?${params.toString()}`
  );
  // Read as "no more chats", an answer of another shape would cut the list short.
  if (!isApiList(answer)) throw new Error('Unexpected answer to the chat list request');
  return toClaudeChatNames(answer);
}

/**
 * Format information for context menus
 */
const EXPORT_FORMATS = [
  { id: 'pdf', labelKey: 'formatPDF' },
  { id: 'docx', labelKey: 'formatDOCX' },
  { id: 'md', labelKey: 'formatMarkdown' },
  { id: 'html', labelKey: 'formatHTML' },
  { id: 'txt', labelKey: 'formatTXT' },
  { id: 'json', labelKey: 'formatJSON' },
] as const;

/**
 * Printable formats (DOCX cannot be printed)
 */
const PRINT_FORMATS = [
  { id: 'pdf', labelKey: 'formatPDF' },
  { id: 'md', labelKey: 'formatMarkdown' },
  { id: 'html', labelKey: 'formatHTML' },
  { id: 'txt', labelKey: 'formatTXT' },
  { id: 'json', labelKey: 'formatJSON' },
] as const;

/**
 * Context menu setup with hierarchical structure
 */
chrome.runtime.onInstalled.addListener(() => {
  createContextMenus();
});

/** Beside the chat's own tab, which hands the chat over (see `shared/transfer.ts`). */
async function openPrintPage(chat: unknown, tab: chrome.tabs.Tab | undefined): Promise<void> {
  if (tab?.id === undefined || typeof chat !== 'string') throw new Error('No chat to print');
  const query = new URLSearchParams({ tab: String(tab.id), chat });
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`print/print.html?${query.toString()}`),
    index: tab.index + 1,
    windowId: tab.windowId,
    openerTabId: tab.id,
  });
}

/**
 * Create all context menus
 */
function createContextMenus(): void {
  // Remove all existing menus first to ensure clean state
  chrome.contextMenus.removeAll(() => {
    console.log(`[${EXTENSION_NAME}] Creating context menus...`);

    // Create Export parent menu
    chrome.contextMenus.create(
      {
        id: 'export',
        title: chrome.i18n.getMessage('exportButton'),
        contexts: ['page'],
        documentUrlPatterns: SUPPORTED_URL_PATTERNS,
      },
      () => {
        if (chrome.runtime.lastError) {
          console.error(
            `[${EXTENSION_NAME}] Error creating Export menu:`,
            chrome.runtime.lastError
          );
        } else {
          console.log(`[${EXTENSION_NAME}] Created Export parent menu`);
        }
      }
    );

    // Create Export submenus for each format
    EXPORT_FORMATS.forEach((format) => {
      chrome.contextMenus.create(
        {
          id: `export-${format.id}`,
          parentId: 'export',
          title: chrome.i18n.getMessage(format.labelKey),
          contexts: ['page'],
          documentUrlPatterns: SUPPORTED_URL_PATTERNS,
        },
        () => {
          if (chrome.runtime.lastError) {
            console.error(
              `[${EXTENSION_NAME}] Error creating Export submenu ${format.id}:`,
              chrome.runtime.lastError
            );
          } else {
            console.log(`[${EXTENSION_NAME}] Created Export submenu: ${format.id}`);
          }
        }
      );
    });

    // Create Print parent menu
    chrome.contextMenus.create(
      {
        id: 'print',
        title: chrome.i18n.getMessage('printButton'),
        contexts: ['page'],
        documentUrlPatterns: SUPPORTED_URL_PATTERNS,
      },
      () => {
        if (chrome.runtime.lastError) {
          console.error(`[${EXTENSION_NAME}] Error creating Print menu:`, chrome.runtime.lastError);
        } else {
          console.log(`[${EXTENSION_NAME}] Created Print parent menu`);
        }
      }
    );

    // Create Print submenus for each format (excluding DOCX)
    PRINT_FORMATS.forEach((format) => {
      chrome.contextMenus.create(
        {
          id: `print-${format.id}`,
          parentId: 'print',
          title: chrome.i18n.getMessage(format.labelKey),
          contexts: ['page'],
          documentUrlPatterns: SUPPORTED_URL_PATTERNS,
        },
        () => {
          if (chrome.runtime.lastError) {
            console.error(
              `[${EXTENSION_NAME}] Error creating Print submenu ${format.id}:`,
              chrome.runtime.lastError
            );
          } else {
            console.log(`[${EXTENSION_NAME}] Created Print submenu: ${format.id}`);
          }
        }
      );
    });

    console.log(`[${EXTENSION_NAME}] Context menu creation initiated`);
  });
}

/**
 * Flag (or clear) a failed request on the toolbar badge.
 *
 * The service worker has no UI of its own, so a `console.error` here is a
 * failure the user never sees. `chrome.action` is already in the manifest;
 * `notifications` is not, and is not worth a store re-review for an error path.
 *
 * ponytail: no auto-clear timer — an MV3 worker can be killed before one fires,
 * leaving the badge stuck. The next export attempt clears it instead.
 */
function setErrorBadge(failed: boolean): void {
  void chrome.action.setBadgeText({ text: failed ? '!' : '' });
  if (failed) {
    void chrome.action.setBadgeBackgroundColor({ color: '#D93025' });
  }
}

/**
 * Send a message to a tab's content script. A tab with no content script — one
 * loaded before install, or after an extension reload — is the common case, and
 * `sendTabMessage` recovers from it by injecting the script and retrying, so
 * the export goes through instead of dying.
 *
 * Fire-and-forget by design (callers do not await it); a failure that survives
 * the injection is surfaced on the badge.
 */
function sendMessageToTab(tabId: number, message: unknown): void {
  setErrorBadge(false);

  void sendTabMessage<MessageResponse>(tabId, message).then((result) => {
    if (result.ok) {
      // `result.ok` only means a reply arrived — the content script answers
      // `{success: false, error}` for a real export/print failure (zero
      // pairs, no exporter, an exporter throw, a blocked print window) just
      // as readily as it answers `{success: true}`. Reading only `ok` here
      // discarded every one of those failures: no badge, no log, nothing.
      if (result.response?.success === false) {
        console.error(`[${EXTENSION_NAME}] Export failed in tab ${tabId}:`, result.response.error);
        setErrorBadge(true);
      }
      return;
    }
    if (result.reason === 'failed') {
      console.error(`[${EXTENSION_NAME}] Failed to deliver message to tab ${tabId}:`, result.error);
    } else {
      // Not a fault: injection was refused, so the page is one this extension
      // cannot reach (restricted URL, revoked host access, dead tab).
      console.debug(`[${EXTENSION_NAME}] No content script in tab ${tabId}:`, result.error);
    }
    setErrorBadge(true);
  });
}

/**
 * Context menu click handler
 */
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const menuId = info.menuItemId as string;

  if (!tab?.id) {
    console.error(`[${EXTENSION_NAME}] No tab ID available`);
    return;
  }

  // Handle Export actions
  if (menuId.startsWith('export-')) {
    // Safe cast: the menu id is built from EXPORT_FORMATS, whose `id`s are all
    // valid ExportFormat values.
    const format = menuId.replace('export-', '') as ExportFormat;
    console.log(`[${EXTENSION_NAME}] Export requested: ${format}`);

    sendMessageToTab(
      tab.id,
      createMessage<ExportConversationMessage>('export_conversation', { format })
    );
  }
  // Handle Print actions
  else if (menuId.startsWith('print-')) {
    // Safe cast: the menu id is built from PRINT_FORMATS, whose `id`s are all
    // valid ExportFormat values.
    const format = menuId.replace('print-', '') as ExportFormat;
    console.log(`[${EXTENSION_NAME}] Print requested: ${format}`);

    sendMessageToTab(
      tab.id,
      createMessage<PrintConversationMessage>('print_conversation', { format })
    );
  }
});

/**
 * Command handler for keyboard shortcuts
 */
chrome.commands.onCommand.addListener((command) => {
  console.log(`[${EXTENSION_NAME}] Command received:`, command);

  if (command === 'export-conversation') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (!tabId) {
        return;
      }
      // No dialog exists to ask which format to use, so export in the last
      // format the user picked in the popup or exported in, falling back to FALLBACK_EXPORT_FORMAT.
      StorageService.getLastExportFormat()
        .then((format) => {
          sendMessageToTab(
            tabId,
            createMessage<ExportConversationMessage>('export_conversation', {
              format: format ?? FALLBACK_EXPORT_FORMAT,
            })
          );
        })
        .catch((error: unknown) => {
          console.error(`[${EXTENSION_NAME}] Failed to send export command:`, error);
        });
    });
  }
});

console.log(`[${EXTENSION_NAME}] Background service worker initialized`);
