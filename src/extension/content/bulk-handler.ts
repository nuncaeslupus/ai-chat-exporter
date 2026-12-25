/**
 * The several-chats page's requests, answered inside the chat page.
 *
 * Loaded on demand by the content script: most page loads never need it.
 */

import type { ExportFormat, IParser } from '../../core/types';
import {
  isExportChatFileMessage,
  isListChatsMessage,
  type ChatListItem,
  type ExportChatFileMessage,
} from '../../shared/bulk';
import { platformForUrl } from '../../shared/sites';
import { ERROR_KEYS, MESSAGE_TYPES } from '../../shared/constants';
import { getMessage } from '../../shared/i18n';
import type { MessageResponse } from '../../shared/messages';
import { offer } from '../../shared/transfer';
import type { ReadChat } from '../build-file';
import { hideBulkPanel, showBulkPanel, updateBulkPanel } from './bulk-panel';
import { readChatList } from './chat-list';
import { showsChat, waitForChat, whenVisible } from './chat-ready';

export type ReadPipeline = (format: ExportFormat, title: string) => Promise<ReadChat>;

/** How often to check that the tab still shows the chat being read. */
const ADDRESS_POLL_MS = 200;

/** Read the chat this tab shows; the several-chats page collects it and builds the file. */
async function readChatFile(
  message: ExportChatFileMessage,
  detect: () => IParser | null,
  readChat: ReadPipeline
): Promise<MessageResponse<string>> {
  showBulkPanel(
    {
      main: getMessage('bulkExporting', [String(message.position), String(message.total)]),
      detail: message.title,
      stop: getMessage('bulkStop'),
    },
    () => {
      // Nobody listening means the page was closed: there is no run to stop.
      chrome.runtime.sendMessage({ type: MESSAGE_TYPES.BULK_CANCEL }).catch(() => undefined);
    }
  );

  if (!(await waitForChat(message.chatId, detect))) {
    throw new Error(ERROR_KEYS.CHAT_NOT_LOADED);
  }

  // The site switches chats without a page load, so a click in the sidebar would
  // put another chat's messages under this title. Going back does not undo it.
  let changed = false;
  const checkAddress = (): void => {
    changed ||= !showsChat(message.chatId);
  };
  const watch = setInterval(checkAddress, ADDRESS_POLL_MS);
  try {
    return await readWhileVisible(message, readChat, () => {
      checkAddress();
      if (changed) throw new Error(ERROR_KEYS.CHAT_CHANGED);
    });
  } finally {
    clearInterval(watch);
  }
}

/** `assertSameChat` throws once the tab has shown another chat. */
async function readWhileVisible(
  message: ExportChatFileMessage,
  readChat: ReadPipeline,
  assertSameChat: () => void
): Promise<MessageResponse<string>> {
  // Older messages only load while the tab is in front. If the user looked
  // away meanwhile the result may be short, so it is read again.
  for (;;) {
    await whenVisible();
    assertSameChat();
    let wasHidden = false;
    const onChange = (): void => {
      wasHidden = true;
    };
    document.addEventListener('visibilitychange', onChange);
    try {
      const chat = await readChat(message.format, message.title);
      assertSameChat();
      if (!wasHidden) return { success: true, data: offer(chat) };
    } finally {
      document.removeEventListener('visibilitychange', onChange);
    }
  }
}

/** Read the site's chat list, with a panel that says how far and can stop. */
async function listChats(): Promise<ChatListItem[]> {
  const platform = platformForUrl(window.location.href);
  if (!platform) return [];
  let stopped = false;
  showBulkPanel(
    {
      main: getMessage('bulkListing', '0'),
      detail: getMessage('bulkKeepOpen'),
      stop: getMessage('bulkListStop'),
    },
    () => {
      stopped = true;
    }
  );
  try {
    return await readChatList(
      platform,
      (found) => {
        updateBulkPanel(getMessage('bulkListing', String(found)));
      },
      () => stopped
    );
  } finally {
    hideBulkPanel();
  }
}

export async function answerBulkMessage(
  message: unknown,
  detect: () => IParser | null,
  readChat: ReadPipeline
): Promise<MessageResponse<string | ChatListItem[]>> {
  if (isListChatsMessage(message)) return { success: true, data: await listChats() };
  if (isExportChatFileMessage(message)) return readChatFile(message, detect, readChat);
  return { success: false, error: 'Unknown message type' };
}
