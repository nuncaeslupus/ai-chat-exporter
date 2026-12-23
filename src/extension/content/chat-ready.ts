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

export const READY_TIMEOUT_MS = 30_000;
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
