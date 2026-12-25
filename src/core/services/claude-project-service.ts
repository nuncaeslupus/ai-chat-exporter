/**
 * Export a whole classic Claude project (claude.ai/project/<uuid>) as one
 * document: the project's instructions, its knowledge file names, then every
 * chat in it, each opening its own section.
 *
 * Built on claude.ai's own API rather than the page: the project page shows
 * only a chat list, and the API returns every turn of every chat without the
 * page having to scroll or navigate. Knowledge file *contents* are never read
 * into the export, only their names.
 */

import { getMessage } from '../../shared/i18n';
import type { Conversation, QAPair } from '../types';
import { escapeHtml } from '../utils/sanitize-html';

export interface ClaudeChatName {
  uuid: string;
  name: string;
}

/** What the export needs from a project, already stripped of file contents. */
export interface ClaudeProjectSummary {
  name: string;
  instructions: string;
  chats: ClaudeChatName[];
  files: string[];
}

/** One chat of the project, its pairs already built from the API. */
export interface ClaudeProjectChat {
  name: string;
  pairs: QAPair[];
}

const PROJECT_PATH_RE =
  /^\/project\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

/** The project uuid when `url` is a classic Claude project page, else null. */
export function extractProjectId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)claude\.ai$/.test(parsed.hostname)) return null;
    return PROJECT_PATH_RE.exec(parsed.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

const listIn = (value: unknown): unknown =>
  Array.isArray(value) ? value : (value as { data?: unknown } | null)?.data;

/** Whether the API answered with a list at all, in either of its spellings. */
export const isApiList = (value: unknown): boolean => Array.isArray(listIn(value));

/** The API answers some lists bare and some as `{ data: [...] }`. */
function asList(value: unknown): Record<string, unknown>[] {
  const list = listIn(value);
  return Array.isArray(list)
    ? list.filter((item): item is Record<string, unknown> => typeof item === 'object' && !!item)
    : [];
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The id and name of each chat in an API list, and nothing else about it. */
export function toClaudeChatNames(conversations: unknown): ClaudeChatName[] {
  return asList(conversations)
    .map((chat) => ({ uuid: str(chat.uuid), name: str(chat.name) }))
    .filter((chat) => chat.uuid !== '');
}

/**
 * Reduce the four project API responses to what the export uses. Runs in the
 * service worker, so knowledge file contents never cross into the page.
 */
export function toClaudeProjectSummary(
  project: unknown,
  conversations: unknown,
  docs: unknown,
  files: unknown
): ClaudeProjectSummary {
  const record = (project ?? {}) as Record<string, unknown>;
  const fileNames = [...asList(docs), ...asList(files)]
    .map((file) => str(file.file_name))
    .filter(Boolean);
  return {
    name: str(record.name),
    instructions: str(record.prompt_template).trim(),
    chats: toClaudeChatNames(conversations),
    files: [...new Set(fileNames)],
  };
}

/**
 * One conversation holding the whole project. Each chat's first pair carries
 * `section` (the chat's name), which every exporter renders as a heading.
 */
export function buildProjectConversation(
  summary: ClaudeProjectSummary,
  chats: ClaudeProjectChat[],
  url: string
): Conversation {
  const pairs: QAPair[] = [];

  // ponytail: instructions, file names and the contents list ride in as
  // answer-only pairs, so no exporter needs a new block type; the 'system'
  // role keeps the "Claude" label off them.
  const note = (id: string, section: string, content: string, htmlContent?: string): void => {
    pairs.push({
      id,
      index: pairs.length,
      section,
      question: { id: `${id}-q`, role: 'user', content: '' },
      answer: { id: `${id}-a`, role: 'system', content, ...(htmlContent && { htmlContent }) },
      selected: true,
    });
  };
  const intro = [
    summary.instructions,
    summary.files.length > 0
      ? `${getMessage('projectKnowledgeFiles')}:\n${summary.files.map((file) => `- ${file}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  // One paragraph per line: without HTML, PDF and Word run the lines together.
  const lines = intro.split('\n').filter((line) => line.trim());
  if (intro) {
    note(
      'project-instructions',
      getMessage('projectInstructions'),
      intro,
      lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')
    );
  }

  const chatTitle = (chat: ClaudeProjectChat, chatIndex: number): string =>
    chat.name || getMessage('projectChat', String(chatIndex + 1));
  // ponytail: a plain numbered list; linked entries are the upgrade, but PDF
  // and TXT have no anchors to link to.
  if (chats.length > 1) {
    note(
      'project-contents',
      getMessage('projectContents'),
      chats.map((chat, i) => `${String(i + 1)}. ${chatTitle(chat, i)}`).join('\n'),
      // Without it, PDF and Word run the entries into one paragraph.
      `<ol>${chats.map((chat, i) => `<li>${escapeHtml(chatTitle(chat, i))}</li>`).join('')}</ol>`
    );
  }

  chats.forEach((chat, chatIndex) => {
    chat.pairs.forEach((pair, pairIndex) => {
      pairs.push({
        ...pair,
        index: pairs.length,
        ...(pairIndex === 0 && { section: chatTitle(chat, chatIndex) }),
      });
    });
  });

  return {
    id: `claude-project-${String(Date.now())}`,
    title: summary.name || 'Claude Project',
    platform: 'claude',
    pairs,
    url,
    exportedAt: new Date(),
  };
}
