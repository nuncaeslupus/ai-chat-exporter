/**
 * What the "Export several chats" page and the content script say to each other.
 *
 * The page (`extension/bulk/`) owns the run: it survives page navigations,
 * which the content script does not, and the service worker may be stopped at
 * any time. The content script reads one page at a time and answers.
 */

import type { ExportFormat, Platform } from '../core/types';
import { MESSAGE_TYPES } from './constants';

/** One chat in the site's own list. */
export interface ChatListItem {
  id: string;
  title: string;
  url: string;
}

export interface ListChatsMessage {
  type: typeof MESSAGE_TYPES.LIST_CHATS;
}

/** Export the chat this tab is showing and hand the file back, not to disk. */
export interface ExportChatFileMessage {
  type: typeof MESSAGE_TYPES.EXPORT_CHAT_FILE;
  chatId: string;
  title: string;
  format: ExportFormat;
  /** 1-based position in the run, for the progress panel on the page. */
  position: number;
  total: number;
}

export interface ChatFile {
  filename: string;
  /** Extension messages are JSON, so the bytes travel as base64. */
  base64: string;
}

/** How many chats one request for Claude's list asks for. */
export const CLAUDE_CHATS_PER_PAGE = 50;

/** The supported sites, whose chat lists can be read, by hostname. */
const BULK_HOSTS: Partial<Record<string, Platform>> = {
  'chatgpt.com': 'chatgpt',
  'chat.openai.com': 'chatgpt',
  'claude.ai': 'claude',
  'gemini.google.com': 'gemini',
  'chat.deepseek.com': 'deepseek',
  'grok.com': 'grok',
};

export function bulkPlatformFor(url: string | undefined): Platform | null {
  if (!url) return null;
  try {
    return BULK_HOSTS[new URL(url).hostname] ?? null;
  } catch {
    return null;
  }
}

function hasType(message: unknown, type: string): boolean {
  return (message as { type?: unknown } | null)?.type === type;
}

export function isListChatsMessage(message: unknown): message is ListChatsMessage {
  return hasType(message, MESSAGE_TYPES.LIST_CHATS);
}

export function isExportChatFileMessage(message: unknown): message is ExportChatFileMessage {
  return hasType(message, MESSAGE_TYPES.EXPORT_CHAT_FILE);
}

export function isBulkCancelMessage(message: unknown): boolean {
  return hasType(message, MESSAGE_TYPES.BULK_CANCEL);
}
