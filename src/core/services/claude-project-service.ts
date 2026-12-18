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

import type { Conversation, QAPair } from '../types';

/** What the export needs from a project, already stripped of file contents. */
export interface ClaudeProjectSummary {
  name: string;
  instructions: string;
  chats: { uuid: string; name: string }[];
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

/** The API answers some lists bare and some as `{ data: [...] }`. */
function asList(value: unknown): Record<string, unknown>[] {
  const list = Array.isArray(value) ? value : (value as { data?: unknown } | null)?.data;
  return Array.isArray(list)
    ? list.filter((item): item is Record<string, unknown> => typeof item === 'object' && !!item)
    : [];
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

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
    chats: asList(conversations)
      .map((chat) => ({ uuid: str(chat.uuid), name: str(chat.name) }))
      .filter((chat) => chat.uuid !== ''),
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

  // ponytail: instructions and file names ride in as one answer-only pair, so
  // no exporter needs a new block type. A dedicated project header is the
  // upgrade if the "Claude" role label above them reads wrong.
  const intro = [
    summary.instructions,
    summary.files.length > 0
      ? `Knowledge files:\n${summary.files.map((file) => `- ${file}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  if (intro) {
    pairs.push({
      id: 'project-instructions',
      index: 0,
      section: 'Project instructions',
      question: { id: 'project-instructions-q', role: 'user', content: '' },
      answer: { id: 'project-instructions-a', role: 'assistant', content: intro },
      selected: true,
    });
  }

  chats.forEach((chat, chatIndex) => {
    chat.pairs.forEach((pair, pairIndex) => {
      pairs.push({
        ...pair,
        index: pairs.length,
        ...(pairIndex === 0 && { section: chat.name || `Chat ${String(chatIndex + 1)}` }),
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
