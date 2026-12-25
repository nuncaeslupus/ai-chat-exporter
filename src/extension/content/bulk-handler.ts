/**
 * The several-chats page's requests, answered inside the chat page.
 *
 * Loaded on demand by the content script: most page loads never need it.
 */

import { FilenameService } from '../../core/services/filename-service';
import type { Conversation, ExportFormat, IExporter, IParser } from '../../core/types';
import {
  isExportChatFileMessage,
  isListChatsMessage,
  type ChatFile,
  type ChatListItem,
  type ExportChatFileMessage,
} from '../../shared/bulk';
import { platformForUrl } from '../../shared/sites';
import { ERROR_KEYS, MESSAGE_TYPES } from '../../shared/constants';
import { getMessage } from '../../shared/i18n';
import type { MessageResponse, UserPreferences } from '../../shared/messages';
import { hideBulkPanel, showBulkPanel, updateBulkPanel } from './bulk-panel';
import { readChatList } from './chat-list';
import { showsChat, waitForChat, whenVisible } from './chat-ready';

export type ExportPipeline = (
  format: ExportFormat,
  title: string
) => Promise<{
  result: { blob: Blob };
  conversation: Conversation;
  prefs: UserPreferences;
  exporter: Pick<IExporter, 'extension'>;
  warning: string | undefined;
}>;

/**
 * Extension messages are capped at 64 MiB and base64 adds a third, so a file
 * past this size is refused here with a reason instead of failing in transit.
 */
const MAX_FILE_BYTES = 45 * 1024 * 1024;
/** How often to check that the tab still shows the chat being read. */
const ADDRESS_POLL_MS = 200;

function blobToBase64(blob: Blob): Promise<string> {
  if (blob.size > MAX_FILE_BYTES) return Promise.reject(new Error(ERROR_KEYS.FILE_TOO_LARGE));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = reader.result as string;
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Could not read the file'));
    };
    reader.readAsDataURL(blob);
  });
}

/** Export the chat this tab shows and return the file instead of saving it. */
async function exportChatFile(
  message: ExportChatFileMessage,
  detect: () => IParser | null,
  exportChat: ExportPipeline
): Promise<MessageResponse<ChatFile>> {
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
    return await readChatFile(message, exportChat, () => {
      checkAddress();
      if (changed) throw new Error(ERROR_KEYS.CHAT_CHANGED);
    });
  } finally {
    clearInterval(watch);
  }
}

/** `assertSameChat` throws once the tab has shown another chat. */
async function readChatFile(
  message: ExportChatFileMessage,
  exportChat: ExportPipeline,
  assertSameChat: () => void
): Promise<MessageResponse<ChatFile>> {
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
      const { result, conversation, prefs, exporter, warning } = await exportChat(
        message.format,
        message.title
      );
      assertSameChat();
      if (!wasHidden) {
        const filename = FilenameService.buildFilename(
          prefs,
          FilenameService.getVariablesFromConversation(conversation),
          exporter.extension
        );
        const data = { filename, base64: await blobToBase64(result.blob) };
        return { success: true, data, ...(warning && { warning }) };
      }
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
  exportChat: ExportPipeline
): Promise<MessageResponse<ChatFile | ChatListItem[]>> {
  if (isListChatsMessage(message)) return { success: true, data: await listChats() };
  if (isExportChatFileMessage(message)) return exportChatFile(message, detect, exportChat);
  return { success: false, error: 'Unknown message type' };
}
