/**
 * Export a new-style Claude project (claude.ai/code/project/chan_...) as one
 * document: its main chat, then every thread, each opening its own section.
 *
 * Built on the project's own API (`/v1/code/channels/...`, probed live
 * 2026-12-18) rather than the page: the page mounts one chat at a time in a
 * virtual list, while the API returns every message of every thread.
 */

import type { Conversation, QAPair } from '../types';
import { getMessage, getUILanguage } from '../../shared/i18n';
import { escapeHtml } from '../utils/sanitize-html';

/** One project message, already stripped to what the export uses. */
export interface ChannelMessage {
  id: string;
  createdAt: string;
  /** Written by a person; otherwise by Claude. */
  human: boolean;
  /** A tool or diff notice (a JSON blob), not conversation. */
  notice: boolean;
  /** Markdown; empty for a message that is only files. */
  body: string;
  files: string[];
  /** Set on a card; `chosen` is the option picked, when it was a decision. */
  card?: { chosen: string };
  /** The thread's own title (its session's), when the API gives one. */
  title?: string;
}

export interface ChannelPage {
  messages: ChannelMessage[];
  nextCursor?: string;
}

export interface ClaudeChannelThread {
  title: string;
  pairs: QAPair[];
}

const CHANNEL_PATH_RE = /^\/code\/project\/(chan_[A-Za-z0-9]+)\/?$/;

/** The channel id when `url` is a new-style Claude project page, else null. */
export function extractChannelId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'claude.ai') return null;
    return CHANNEL_PATH_RE.exec(parsed.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * A card notice (`{"kind":"widget","widget":"card",...}`) as markdown: a
 * decision card's question and options, or any other card's block texts. Never
 * the raw JSON. The labels are left to `messageText`: this runs in the service
 * worker, which does not know the language the user chose.
 */
export function readCard(card: Record<string, unknown>): { body: string; chosen: string } {
  const answered = (card.answers_decision ?? {}) as {
    decision?: { question?: unknown; options?: unknown };
    outcome?: { label?: unknown };
  };
  const question = str(answered.decision?.question);
  if (question) {
    const options = (Array.isArray(answered.decision?.options) ? answered.decision.options : [])
      .map((o) => str((o as { label?: unknown } | null)?.label))
      .filter(Boolean);
    return {
      body: [question, options.map((o) => `- ${o}`).join('\n')].filter(Boolean).join('\n\n'),
      chosen: str(answered.outcome?.label),
    };
  }
  const blocks = ((card.input as { blocks?: unknown } | undefined)?.blocks ?? []) as unknown[];
  const texts = (Array.isArray(blocks) ? blocks : [])
    .map((b) => str((b as { text?: unknown } | null)?.text))
    .filter(Boolean);
  return { body: texts.join('\n\n') || str(card.text), chosen: '' };
}

/** A message's markdown, with a card's labels in the chosen language. */
export function messageText({ body, card }: ChannelMessage): string {
  if (!card) return body;
  if (!body) return `[${getMessage('projectCard')}]`;
  return card.chosen ? `${body}\n\n${getMessage('cardChosen', card.chosen)}` : body;
}

/** The card inside a notice body, or null for any other notice. */
function parseCard(body: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown> | null;
    return parsed?.kind === 'widget' && parsed.widget === 'card' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reduce one timeline/thread API page to `ChannelMessage`s. Runs in the
 * service worker, so account ids and session ids never reach the page.
 */
export function toChannelPage(response: unknown): ChannelPage {
  const { data, next_cursor } = (response ?? {}) as { data?: unknown; next_cursor?: unknown };
  const messages = (Array.isArray(data) ? data : [])
    .filter((m): m is Record<string, unknown> => typeof m === 'object' && m !== null)
    .map((m) => {
      // A card is conversation (a question put to the person), unlike the
      // other notices (tool calls, status lines): keep it, as text.
      const notice = m.server_notice === true ? parseCard(str(m.body)) : null;
      const card = notice && readCard(notice);
      const sessions = Array.isArray(m.bound_sessions) ? m.bound_sessions : [];
      const title = str((sessions[0] as { title?: unknown } | undefined)?.title).trim();
      return {
        id: str(m.id),
        createdAt: str(m.created_at),
        human: Boolean(m.author_account_id),
        notice: m.server_notice === true && !card,
        body: card ? card.body : str(m.body),
        ...(card && { card: { chosen: card.chosen } }),
        files: (Array.isArray(m.attachments) ? m.attachments : [])
          .map((a) => str((a as { filename?: unknown } | null)?.filename))
          .filter(Boolean),
        ...(title && { title }),
      };
    });
  return {
    messages,
    ...(typeof next_cursor === 'string' && next_cursor && { nextCursor: next_cursor }),
  };
}

/**
 * Pair a chat's messages: a person's message opens a pair, and every Claude
 * message after it, up to the next person's, joins its answer. Claude
 * messages before any question become an answer-only pair. Notices are
 * dropped. `toHtml` renders a body's markdown.
 */
export function pairsFromChannelMessages(
  messages: ChannelMessage[],
  toHtml: (markdown: string) => string
): QAPair[] {
  const pairs: QAPair[] = [];
  const sorted = [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let open: QAPair | null = null;
  for (const message of sorted) {
    if (message.notice) continue;
    const body = messageText(message);
    const text =
      body ||
      (message.files.length > 0 ? getMessage('attachedFiles', message.files.join(', ')) : '');
    if (!text) continue;
    const timestamp = new Date(message.createdAt);
    const content = {
      id: message.id,
      content: text,
      ...(body && { htmlContent: toHtml(body) }),
      ...(!Number.isNaN(timestamp.getTime()) && { timestamp }),
    };
    if (message.human) {
      open = {
        id: message.id,
        index: pairs.length,
        question: { ...content, role: 'user' },
        answer: { id: `${message.id}-answer`, role: 'assistant', content: '' },
        selected: true,
      };
      pairs.push(open);
    } else if (open) {
      const answer = open.answer;
      open.answer = {
        ...answer,
        content: [answer.content, content.content].filter(Boolean).join('\n\n'),
        ...((answer.htmlContent ?? content.htmlContent) && {
          htmlContent: [answer.htmlContent, content.htmlContent].filter(Boolean).join('\n'),
        }),
        ...(!answer.timestamp && content.timestamp && { timestamp: content.timestamp }),
      };
    } else {
      open = {
        id: message.id,
        index: pairs.length,
        question: { id: `${message.id}-question`, role: 'user', content: '' },
        answer: { ...content, role: 'assistant' },
        selected: true,
      };
      pairs.push(open);
    }
  }
  return pairs;
}

/**
 * A thread's heading: its own title, as the Threads panel shows it, else the
 * first line of its opening message; kept short.
 */
export function threadTitle(root: ChannelMessage | undefined, index: number): string {
  const line = (root?.title ?? (root ? messageText(root) : ''))
    .split('\n')
    .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
    .find(Boolean);
  if (!line) return getMessage('projectThread', String(index + 1));
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** The main chat, then a Contents list and every thread under its own section. */
export function buildChannelConversation(
  name: string,
  main: QAPair[],
  threads: ClaudeChannelThread[],
  url: string
): Conversation {
  const pairs: QAPair[] = [];
  const sections: [string, QAPair[]][] = [
    [getMessage('projectMainChat'), main],
    ...threads.map((t): [string, QAPair[]] => [t.title, t.pairs]),
  ];
  const nonEmpty = sections.filter(([, p]) => p.length > 0);
  // Scheduled runs all share one title: their day tells them apart.
  const counts = new Map<string, number>();
  for (const [title] of nonEmpty) counts.set(title, (counts.get(title) ?? 0) + 1);
  const dayFormat = new Intl.DateTimeFormat(getUILanguage(), { dateStyle: 'medium' });
  for (const section of nonEmpty) {
    const first = section[1][0];
    const when = first?.question.timestamp ?? first?.answer.timestamp;
    if ((counts.get(section[0]) ?? 0) > 1 && when) {
      section[0] = `${section[0]} (${dayFormat.format(when)})`;
    }
  }
  // ponytail: a plain numbered list, as for classic projects; PDF and TXT
  // have no anchors to link to.
  if (nonEmpty.length > 1) {
    pairs.push({
      id: 'channel-contents',
      index: 0,
      section: getMessage('projectContents'),
      question: { id: 'channel-contents-q', role: 'user', content: '' },
      answer: {
        id: 'channel-contents-a',
        role: 'system',
        content: nonEmpty.map(([title], i) => `${String(i + 1)}. ${title}`).join('\n'),
        // Without it, PDF and Word run the entries into one paragraph.
        htmlContent: `<ol>${nonEmpty.map(([title]) => `<li>${escapeHtml(title)}</li>`).join('')}</ol>`,
      },
      selected: true,
    });
  }
  for (const [title, sectionPairs] of nonEmpty) {
    sectionPairs.forEach((pair, i) => {
      pairs.push({ ...pair, index: pairs.length, ...(i === 0 && { section: title }) });
    });
  }
  return {
    id: `claude-channel-${String(Date.now())}`,
    title: name || 'Claude Project',
    platform: 'claude',
    pairs,
    url,
    exportedAt: new Date(),
  };
}
