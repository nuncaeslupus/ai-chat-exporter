/**
 * New-style Claude projects (claude.ai/code/project/chan_...). The API shape
 * follows a live probe (2026-12-18); every value here is invented.
 */

import { describe, it, expect } from 'vitest';
import {
  buildChannelConversation,
  extractChannelId,
  pairsFromChannelMessages,
  threadTitle,
  toChannelPage,
  type ChannelMessage,
} from '../../../../src/core/services/claude-channel-service';

const msg = (
  id: string,
  minute: number,
  who: 'human' | 'claude' | 'notice',
  body: string,
  files: string[] = []
): ChannelMessage => ({
  id,
  createdAt: `2026-12-18T10:${String(minute).padStart(2, '0')}:00Z`,
  human: who === 'human',
  notice: who === 'notice',
  body,
  files,
});

const toHtml = (md: string): string => `<p>${md}</p>`;

describe('extractChannelId', () => {
  it('reads the channel of a new-style project page, whatever its query', () => {
    expect(extractChannelId('https://claude.ai/code/project/chan_Ab12?thread=cmsg_X')).toBe(
      'chan_Ab12'
    );
    expect(extractChannelId('https://claude.ai/project/0000')).toBeNull();
    expect(extractChannelId('https://evil.example/code/project/chan_Ab12')).toBeNull();
  });
});

describe('toChannelPage', () => {
  it('keeps what the export needs and drops account ids', () => {
    const page = toChannelPage({
      data: [
        {
          id: 'm1',
          created_at: '2026-12-18T10:00:00Z',
          author_account_id: 'acct_secret',
          body: null,
          attachments: [{ file_id: 'f', filename: 'plan.pdf', size_bytes: 1 }],
        },
        { id: 'm2', created_at: 'x', author_session_id: 'sess', server_notice: true, body: '{}' },
      ],
      next_cursor: 'c2',
    });

    expect(page).toEqual({
      messages: [
        {
          id: 'm1',
          createdAt: '2026-12-18T10:00:00Z',
          human: true,
          notice: false,
          body: '',
          files: ['plan.pdf'],
        },
        { id: 'm2', createdAt: 'x', human: false, notice: true, body: '{}', files: [] },
      ],
      nextCursor: 'c2',
    });
    expect(JSON.stringify(page)).not.toContain('acct_secret');
  });
});

describe('pairsFromChannelMessages', () => {
  it('pairs in time order, joins consecutive Claude messages, drops notices', () => {
    // Newest first, as the thread API sends them.
    const pairs = pairsFromChannelMessages(
      [
        msg('c3', 5, 'claude', 'Lavender.'),
        msg('h2', 4, 'human', 'And the border?'),
        msg('n1', 3, 'notice', '{"diff":"..."}'),
        msg('c2', 2, 'claude', 'Done: three rows.'),
        msg('c1', 1, 'claude', 'Starting now.'),
        msg('h1', 0, 'human', 'Plan the bed.'),
      ],
      toHtml
    );

    expect(pairs.map((p) => [p.question.content, p.answer.content])).toEqual([
      ['Plan the bed.', 'Starting now.\n\nDone: three rows.'],
      ['And the border?', 'Lavender.'],
    ]);
    expect(pairs[0]?.answer.htmlContent).toBe('<p>Starting now.</p>\n<p>Done: three rows.</p>');
  });

  it('names the files of a question that is only files', () => {
    const originalChrome = globalThis.chrome;
    globalThis.chrome = {
      ...originalChrome,
      i18n: {
        getUILanguage: () => 'en',
        getMessage: (key: string, sub?: string | string[]) =>
          key === 'attachedFiles' ? `Attached: ${String(sub)}` : key,
      },
    } as unknown as typeof chrome;
    const pairs = pairsFromChannelMessages(
      [msg('h1', 0, 'human', '', ['map.png']), msg('c1', 1, 'claude', 'Nice map.')],
      toHtml
    );

    expect(pairs[0]?.question.content).toBe('Attached: map.png');
    globalThis.chrome = originalChrome;
  });

  it('keeps Claude messages that come before any question', () => {
    const pairs = pairsFromChannelMessages([msg('c1', 0, 'claude', 'Welcome.')], toHtml);

    expect(pairs.map((p) => [p.question.content, p.answer.content])).toEqual([['', 'Welcome.']]);
  });
});

describe('threadTitle', () => {
  it('uses the first line of the opening message, without markdown marks', () => {
    expect(threadTitle(msg('r', 0, 'human', '## Seed order\nDetails'), 0)).toBe('Seed order');
    expect(threadTitle(msg('r', 0, 'human', 'x'.repeat(100)), 0)).toHaveLength(80);
    expect(threadTitle(undefined, 2)).toBe('Thread 3');
  });
});

describe('buildChannelConversation', () => {
  it('lists the sections, then the main chat, then each thread', () => {
    const main = pairsFromChannelMessages(
      [msg('h1', 0, 'human', 'Q main'), msg('c1', 1, 'claude', 'A main')],
      toHtml
    );
    const thread = pairsFromChannelMessages(
      [msg('h2', 2, 'human', 'Q thread'), msg('c2', 3, 'claude', 'A thread')],
      toHtml
    );

    const conversation = buildChannelConversation(
      'Garden',
      main,
      [
        { title: 'Seed order', pairs: thread },
        { title: 'Empty', pairs: [] },
      ],
      'https://claude.ai/code/project/chan_X'
    );

    expect(conversation.title).toBe('Garden');
    expect(conversation.pairs.map((p) => p.section)).toEqual([
      'Contents',
      'Main chat',
      'Seed order',
    ]);
    expect(conversation.pairs[0]?.answer).toMatchObject({
      role: 'system',
      content: '1. Main chat\n2. Seed order',
    });
    expect(conversation.pairs.map((p) => p.index)).toEqual([0, 1, 2]);
  });
});
