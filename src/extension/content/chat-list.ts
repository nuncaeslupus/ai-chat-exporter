/**
 * Read the site's own list of chats off its sidebar.
 *
 * Both sites load the list a page at a time as it is scrolled (checked live
 * 2026-12-23: ChatGPT about 5 chats per page, Gemini 20). Scrolling only loads
 * more while the tab is visible: the caller keeps this tab in front, and the
 * reading pauses if the user looks elsewhere.
 */

import type { Platform } from '../../core/types';
import type { ChatListItem } from '../../shared/bulk';
import { whenVisible } from './chat-ready';

interface ChatListSelectors {
  link: string;
  /** The title inside the link, without unread badges and the like. */
  title: string;
  id: RegExp;
}

const CHAT_LISTS: Partial<Record<Platform, ChatListSelectors>> = {
  chatgpt: {
    link: 'nav a[href*="/c/"]',
    title: '[data-thread-title]',
    id: /\/c\/([\w-]+)/,
  },
  gemini: {
    link: 'infinite-scroller a[href*="/app/"], bard-sidenav a[href*="/app/"]',
    title: '.title-text',
    id: /\/app\/([\w-]+)/,
  },
};

/** Stop asking for more after this many pages, whatever the site does. */
export const MAX_LIST_PAGES = 1000;
/** How long the site gets to deliver the next page before the list counts as complete. */
export const LIST_WAIT_MS = 5000;
const POLL_MS = 150;
/**
 * Gemini names some chats with their whole first message (8,663 characters seen
 * live), which would fill the list and push the date out of the file name.
 */
const MAX_TITLE_LENGTH = 120;

function shorten(title: string): string {
  const letters = [...title];
  if (letters.length <= MAX_TITLE_LENGTH) return title;
  return `${letters
    .slice(0, MAX_TITLE_LENGTH - 1)
    .join('')
    .trimEnd()}…`;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function collect(doc: Document, list: ChatListSelectors, into: Map<string, ChatListItem>): void {
  for (const link of doc.querySelectorAll<HTMLAnchorElement>(list.link)) {
    const id = list.id.exec(link.pathname)?.[1];
    if (!id || into.has(id)) continue;
    const title = (link.querySelector(list.title) ?? link).textContent.replace(/\s+/g, ' ').trim();
    into.set(id, { id, title: shorten(title) || id, url: `${link.origin}${link.pathname}` });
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

export async function readChatList(
  platform: Platform,
  onProgress: (found: number) => void,
  isStopped: () => boolean,
  doc: Document = document
): Promise<ChatListItem[]> {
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
      for (let waited = 0; waited < LIST_WAIT_MS && !isStopped(); waited += POLL_MS) {
        if (doc.hidden) {
          // Nothing loads in a hidden tab, which must not read as "no more chats".
          await whenVisible(doc);
          waited = 0;
        }
        // Half way through, leave the bottom for one step: a page that missed
        // the first scroll only reacts to the next one.
        const nudge = Math.abs(waited - LIST_WAIT_MS / 2) < POLL_MS / 2;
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
