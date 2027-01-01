/**
 * Wait until a chat that was just opened can be exported.
 *
 * The page is "loaded" long before its messages are there, and a hidden tab
 * neither renders nor loads older messages, so both have to be waited for.
 */

import {
  CHATGPT_SELECTORS,
  EMBEDDED_FRAME_REPORT_ATTR,
  EMBEDDED_FRAME_REPORT_HTML_ATTR,
} from '../../core/parsers/chatgpt/selectors';
import type { IParser } from '../../core/types';

export const READY_TIMEOUT_MS = 20_000;
/** A Deep Research report is relayed out of its own frame, which loads last. */
export const FRAME_TIMEOUT_MS = 8_000;
const POLL_MS = 300;
/** Unchanged for this many polls in a row counts as finished. */
const STABLE_POLLS = 4;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function whenVisible(doc: Document = document): Promise<void> {
  if (!doc.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const check = (): void => {
      if (doc.hidden) return;
      doc.removeEventListener('visibilitychange', check);
      resolve();
    };
    doc.addEventListener('visibilitychange', check);
  });
}

/** A deleted chat sends the browser to the home page, and the user can click another one. */
export const showsChat = (chatId: string): boolean => window.location.href.includes(chatId);

/** Whether the messages of `chatId` are on the page and have stopped changing. */
export async function waitForChat(
  chatId: string,
  detect: () => IParser | null,
  doc: Document = document
): Promise<boolean> {
  let last = '';
  let stable = 0;
  for (let waited = 0; waited < READY_TIMEOUT_MS; waited += POLL_MS) {
    await whenVisible(doc);
    const parser = showsChat(chatId) ? detect() : null;
    const pairs = parser?.parse().conversation?.pairs ?? [];
    const seen =
      pairs.map((p) => p.question.content.length + p.answer.content.length).join() ||
      String(parser?.looseAnswerLength?.() || '');
    stable = seen !== '' && seen === last ? stable + 1 : 0;
    last = seen;
    if (stable >= STABLE_POLLS) {
      await waitForFrames(doc);
      return true;
    }
    await wait(POLL_MS);
  }
  return false;
}

/**
 * Watch for the site refusing requests because too many chats were opened in a
 * row. ChatGPT does so after about 100 (live 2027-01-01): it answers 429 for up
 * to a minute, and a chat opened meanwhile shows an error instead of messages.
 * Sometimes it does not answer at all, and the chat stays at "Loading".
 *
 * An observer, because the browser's own list of requests stops at 250.
 */
export function watchForBusySite(doc: Document = document): {
  isBusy: () => boolean;
  /** Whether a request made after `time` (as `performance.now()`) was refused. */
  refusedSince: (time: number) => boolean;
  stop: () => void;
} {
  /** When the last refused request was made. */
  let refusedAt = -1;
  const note = (entries: PerformanceEntryList): void => {
    for (const entry of entries) {
      if (
        (entry as PerformanceResourceTiming).responseStatus === 429 &&
        entry.name.startsWith(`${window.location.origin}/`)
      ) {
        refusedAt = Math.max(refusedAt, entry.startTime);
      }
    }
  };
  const observer = new PerformanceObserver((list) => {
    note(list.getEntries());
  });
  observer.observe({ type: 'resource', buffered: true });
  return {
    isBusy: () => {
      note(observer.takeRecords());
      return refusedAt >= 0 || doc.querySelector(CHATGPT_SELECTORS.custom.threadOpening) !== null;
    },
    refusedSince: (time) => {
      note(observer.takeRecords());
      return refusedAt >= time;
    },
    stop: () => {
      observer.disconnect();
    },
  };
}

async function waitForFrames(doc: Document): Promise<void> {
  for (let waited = 0; waited < FRAME_TIMEOUT_MS; waited += POLL_MS) {
    const pending = [...doc.querySelectorAll(CHATGPT_SELECTORS.custom.embeddedWidgetFrame)].some(
      (frame) =>
        !frame.hasAttribute(EMBEDDED_FRAME_REPORT_ATTR) &&
        !frame.hasAttribute(EMBEDDED_FRAME_REPORT_HTML_ATTR)
    );
    if (!pending) return;
    await wait(POLL_MS);
  }
}
