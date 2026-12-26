/**
 * Read the site's own list of chats: off the sidebar on ChatGPT, Gemini and DeepSeek,
 * from the site's own API on Claude and Grok (see `readClaudeChats`, `readGrokChats`).
 *
 * The sidebars load the list a page at a time as it is scrolled (checked live
 * 2026-12-23: ChatGPT about 5 chats per page, Gemini 20). Scrolling only loads
 * more while the tab is visible: the caller keeps this tab in front, and the
 * reading pauses if the user looks elsewhere.
 */

import { ClaudeApiService } from '../../core/services/claude-api-service';
import { GrokApiService } from '../../core/services/grok-api-service';
import type { Platform } from '../../core/types';
import { CLAUDE_CHATS_PER_PAGE, type ChatListItem } from '../../shared/bulk';
import { shorten } from '../../core/utils/shorten';
import { whenVisible } from './chat-ready';

interface ChatListSelectors {
  link: string;
  /** The title inside the link, without unread badges and the like. */
  title: string;
  id: RegExp;
  /** How long the site gets to deliver the next page before the list counts as complete. */
  pageWaitMs: number;
}

const CHAT_LISTS: Partial<Record<Platform, ChatListSelectors>> = {
  chatgpt: {
    link: 'nav a[href*="/c/"]',
    title: '[data-thread-title]',
    id: /\/c\/([\w-]+)/,
    // One page took about 15 s (live 2026-12-26), and 5 s gave lists cut short.
    pageWaitMs: 20_000,
  },
  gemini: {
    link: 'infinite-scroller a[href*="/app/"], bard-sidenav a[href*="/app/"]',
    title: '.title-text',
    id: /\/app\/([\w-]+)/,
    // One of 27 pages took 5.2 s (live 2026-12-23): 5 s lost the last 100 chats.
    pageWaitMs: 15_000,
  },
  // Loaded whole with 63 chats (checked live 2026-12-23). The link's only text
  // is its title.
  deepseek: {
    link: 'a[href*="/a/chat/s/"]',
    title: ':scope > div:not(:empty)',
    id: /\/a\/chat\/s\/([\w-]+)/,
    pageWaitMs: 5000,
  },
};

/** Stop asking for more after this many pages, whatever the site does. */
export const MAX_LIST_PAGES = 1000;
/** How long the sidebar gets to appear. */
export const LIST_WAIT_MS = 5000;
/** How often the bottom is left for one step, see below. */
const NUDGE_EVERY_MS = 2400;
const POLL_MS = 150;
/** Chats each page of Claude's list shares with the one before. */
const PAGE_OVERLAP = 5;
/**
 * Gemini names some chats with their whole first message (8,663 characters seen
 * live), which would fill the list and push the date out of the file name.
 */
const MAX_TITLE_LENGTH = 120;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function collect(doc: Document, list: ChatListSelectors, into: Map<string, ChatListItem>): void {
  for (const link of doc.querySelectorAll<HTMLAnchorElement>(list.link)) {
    const id = list.id.exec(link.pathname)?.[1];
    if (!id || into.has(id)) continue;
    const title = (link.querySelector(list.title) ?? link).textContent.replace(/\s+/g, ' ').trim();
    into.set(id, {
      id,
      title: shorten(title, MAX_TITLE_LENGTH) || id,
      url: `${link.origin}${link.pathname}`,
    });
  }
}

function scrollerOf(link: Element | null): HTMLElement | null {
  const view = link?.ownerDocument.defaultView;
  for (let node = link?.parentElement; node && view; node = node.parentElement) {
    if (
      /auto|scroll/.test(view.getComputedStyle(node).overflowY) &&
      node.scrollHeight > node.clientHeight
    ) {
      return node;
    }
  }
  return null;
}

/**
 * Claude's list comes from the API the extension already reads artifacts and
 * projects from, so it does not depend on how much of it the page shows.
 *
 * The paging has not been checked live, and a list cut short would look
 * complete, so whatever does not fit the guess is an error. Pages overlap, so
 * a chat deleted meanwhile does not make the offset skip one, and the list ends
 * at a page that holds no more than the overlap. A longer page with nothing new
 * means the offset is ignored: fine only if the limit is too, and everything
 * came at once.
 */
async function readClaudeChats(
  onProgress: (found: number) => void,
  isStopped: () => boolean,
  doc: Document
): Promise<ChatListItem[]> {
  const organizationId = await ClaudeApiService.organizationIdFor(doc);
  if (!organizationId) throw new Error('No Claude organization to list chats from');
  const found = new Map<string, ChatListItem>();
  let offset = 0;
  for (let page = 0; page < MAX_LIST_PAGES && !isStopped(); page += 1) {
    const chats = await ClaudeApiService.fetchChatPage({ organizationId, offset });
    if (!chats) throw new Error('Could not read the Claude chat list');
    const before = found.size;
    for (const { uuid, name } of chats) {
      if (found.has(uuid)) continue;
      const title = name.replace(/\s+/g, ' ').trim();
      found.set(uuid, {
        id: uuid,
        title: shorten(title || uuid, MAX_TITLE_LENGTH),
        url: `https://claude.ai/chat/${uuid}`,
      });
    }
    if (found.size === before) {
      if (chats.length > PAGE_OVERLAP && chats.length <= CLAUDE_CHATS_PER_PAGE) {
        throw new Error('The Claude chat list repeats itself');
      }
      break;
    }
    // By what came back, not by what was asked for: a server may cap the limit.
    offset += Math.max(1, chats.length - PAGE_OVERLAP);
    onProgress(found.size);
  }
  return [...found.values()];
}

/** Grok's sidebar holds buttons without an address, so its API is asked. */
async function readGrokChats(
  onProgress: (found: number) => void,
  isStopped: () => boolean
): Promise<ChatListItem[]> {
  const found = new Map<string, ChatListItem>();
  let pageToken = '';
  for (let page = 0; page < MAX_LIST_PAGES && !isStopped(); page += 1) {
    const { chats, nextPageToken } = await GrokApiService.fetchChatPage(pageToken);
    for (const { id, title } of chats) {
      if (found.has(id)) continue;
      found.set(id, {
        id,
        title: shorten(title.replace(/\s+/g, ' ').trim() || id, MAX_TITLE_LENGTH),
        url: `https://grok.com/c/${id}`,
      });
    }
    onProgress(found.size);
    if (!nextPageToken) return [...found.values()];
    if (nextPageToken === pageToken) throw new Error('The Grok chat list repeats itself');
    pageToken = nextPageToken;
  }
  if (!isStopped()) throw new Error('The Grok chat list does not end');
  return [...found.values()];
}

export async function readChatList(
  platform: Platform,
  onProgress: (found: number) => void,
  isStopped: () => boolean,
  doc: Document = document
): Promise<ChatListItem[]> {
  if (platform === 'claude') return readClaudeChats(onProgress, isStopped, doc);
  if (platform === 'grok') return readGrokChats(onProgress, isStopped);
  const list = CHAT_LISTS[platform];
  if (!list) return [];
  const found = new Map<string, ChatListItem>();

  // The sidebar renders after the page does.
  for (let waited = 0; waited < LIST_WAIT_MS; waited += POLL_MS) {
    collect(doc, list, found);
    if (found.size > 0 || isStopped()) break;
    await wait(POLL_MS);
  }
  onProgress(found.size);

  // Looked up again at every step: the list may not overflow until its second
  // page is in, and the site may rebuild it while it loads.
  let original: { scroller: HTMLElement; top: number } | null = null;
  try {
    for (let page = 0; page < MAX_LIST_PAGES && !isStopped(); page += 1) {
      const before = found.size;
      // With no list on the page there is no next page to be slow.
      const pageWaitMs = before > 0 ? list.pageWaitMs : LIST_WAIT_MS;
      for (let waited = 0; waited < pageWaitMs && !isStopped(); waited += POLL_MS) {
        if (doc.hidden) {
          // Nothing loads in a hidden tab, which must not read as "no more chats".
          await whenVisible(doc);
          waited = 0;
        }
        // Leave the bottom for one step now and then: a page that missed the
        // first scroll only reacts to the next one.
        const nudge = waited > 0 && waited % NUDGE_EVERY_MS === 0;
        const scroller = scrollerOf(doc.querySelector(list.link));
        if (scroller) {
          original ??= { scroller, top: scroller.scrollTop };
          scroller.scrollTop = nudge
            ? Math.max(0, scroller.scrollHeight - 2 * scroller.clientHeight)
            : scroller.scrollHeight;
        }
        await wait(POLL_MS);
        collect(doc, list, found);
        if (found.size > before) break;
      }
      if (found.size === before) break;
      onProgress(found.size);
    }
  } finally {
    if (original) original.scroller.scrollTop = original.top;
  }
  return [...found.values()];
}
