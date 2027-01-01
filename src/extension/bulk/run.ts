/**
 * Export a list of chats, one after another, in a tab opened for it.
 *
 * Opening each chat for real is slower than asking the site's private API, but
 * it reads exactly what the single-chat export reads and works on every site
 * that has a parser. One at a time also keeps the pace of a person browsing.
 */

import type { ExportFormat } from '../../core/types';
import type { MessageResponse } from '../../shared/messages';
import {
  isBulkCancelMessage,
  type ChatListItem,
  type ExportChatFileMessage,
} from '../../shared/bulk';
import { ERROR_KEYS, MESSAGE_TYPES } from '../../shared/constants';
import { sendTabMessage } from '../../shared/tab-messaging';
import { collect } from '../../shared/transfer';
import { buildFile, type ReadChat } from '../build-file';

/** A Blob, because the browser can keep those out of the page's memory. */
export interface ReadyFile {
  filename: string;
  blob: Blob;
}

export interface RunResult {
  files: { chat: ChatListItem; file: ReadyFile }[];
  failed: { chat: ChatListItem; reason: string }[];
  /** Exported, but the exporter warned that something may be missing. */
  partial: ChatListItem[];
  /** The user stopped it, or too many chats in a row failed. */
  stopped: boolean;
}

/** A page that never reports "complete" is asked anyway after this long. */
const LOAD_TIMEOUT_MS = 45_000;
/** Signed out or rate limited: going on would only fail for every other chat. */
export const MAX_FAILURES_IN_A_ROW = 3;
/** The chat page waits a minute before it reports a busy site, so this is minutes. */
export const MAX_BUSY_PAUSES = 3;
/** Loading the page again would end the same way. */
const FINAL_ERRORS: readonly string[] = [ERROR_KEYS.CHAT_CHANGED];

/** Load `url` in the tab; resolves once that page (not the previous one) is loaded. */
function navigate(tabId: number, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let started = false;
    const finish = (): void => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve();
    };
    const onUpdated = (id: number, change: { status?: string }): void => {
      if (id !== tabId) return;
      if (change.status === 'loading') started = true;
      if (change.status === 'complete' && started) finish();
    };
    const timer = setTimeout(finish, LOAD_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.update(tabId, { url }).catch((error: unknown) => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

export async function runExport(
  chats: ChatListItem[],
  format: ExportFormat,
  onProgress: (position: number, chat: ChatListItem, tabId: number) => void
): Promise<RunResult> {
  const result: RunResult = { files: [], failed: [], partial: [], stopped: false };
  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  const tabId = tab.id;
  if (tabId === undefined) throw new Error('No tab to export in');

  let stop: () => void = () => undefined;
  const stopped = new Promise<'stopped'>((resolve) => {
    stop = () => {
      result.stopped = true;
      resolve('stopped');
    };
  });
  const onMessage = (message: unknown, sender: chrome.runtime.MessageSender): void => {
    if (isBulkCancelMessage(message) && sender.tab?.id === tabId) stop();
  };
  const onRemoved = (id: number): void => {
    if (id === tabId) stop();
  };
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.tabs.onRemoved.addListener(onRemoved);

  const exportOne = async (chat: ChatListItem, position: number): Promise<void> => {
    await navigate(tabId, chat.url);
    const message: ExportChatFileMessage = {
      type: MESSAGE_TYPES.EXPORT_CHAT_FILE,
      chatId: chat.id,
      title: chat.title,
      format,
      position,
      total: chats.length,
    };
    const answer = await sendTabMessage<MessageResponse<string> | undefined>(tabId, message);
    if (!answer.ok) throw new Error(answer.error);
    const response = answer.response;
    if (!response?.success || !response.data) throw new Error(response?.error ?? '');
    const { blob, filename, warning } = await buildFile(
      await collect<ReadChat>(tabId, response.data),
      format
    );
    // A chat that finished after Stop was pressed is not part of the result.
    if (result.stopped) return;
    result.files.push({ chat, file: { filename, blob } });
    if (warning) result.partial.push(chat);
  };

  // Gemini sometimes opens a chat without its messages (4 of 12, live
  // 2026-12-23); the same chats were fine a minute later.
  const exportWithRetry = async (chat: ChatListItem, position: number): Promise<void> => {
    let pauses = 0;
    let retried = false;
    for (;;) {
      try {
        await exportOne(chat, position);
        return;
      } catch (error) {
        const reason = error instanceof Error ? error.message : '';
        if (result.stopped || FINAL_ERRORS.includes(reason)) throw error;
        if (reason === ERROR_KEYS.SITE_BUSY) {
          pauses += 1;
          if (pauses > MAX_BUSY_PAUSES) throw error;
        } else {
          if (retried) throw error;
          retried = true;
        }
      }
    }
  };

  try {
    let failuresInARow = 0;
    for (const [index, chat] of chats.entries()) {
      onProgress(index + 1, chat, tabId);
      const outcome = await Promise.race([
        exportWithRetry(chat, index + 1).then(
          () => 'done' as const,
          (error: unknown) => (error instanceof Error ? error : new Error(String(error)))
        ),
        stopped,
      ]);
      if (outcome === 'stopped' || result.stopped) break;
      if (outcome === 'done') {
        failuresInARow = 0;
        continue;
      }
      result.failed.push({ chat, reason: outcome.message });
      failuresInARow += 1;
      if (failuresInARow === MAX_FAILURES_IN_A_ROW && index + 1 < chats.length) {
        result.stopped = true;
        break;
      }
    }
  } finally {
    chrome.runtime.onMessage.removeListener(onMessage);
    chrome.tabs.onRemoved.removeListener(onRemoved);
    await chrome.tabs.remove(tabId).catch(() => undefined);
  }
  return result;
}
