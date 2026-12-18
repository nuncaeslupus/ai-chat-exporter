/**
 * Claude project transcripts (claude.ai/code/project/<id>), probed live
 * 2026-12-18. The structure below is copied from that page; every word of
 * text is invented.
 *
 * Before this fix a project page exported 16 turns with no question and no
 * answer text at all: the user's words sit in `[data-prose-font]` (no
 * `p.whitespace-pre-wrap`), the reply body is `[data-alluvium]` (no
 * `standard-markdown` class), and one question is answered by several
 * assistant messages in a row, of which all but the first were dropped.
 */

import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { ClaudeParser } from '../../../../src/core/parsers/claude/parser';

const user = (key: string, text: string): string => `
  <div data-testid="transcript-row"><div role="article" data-message-count="1">
    <div data-turn-key="${key}"><div data-balanced=""><div data-testid="user-message" class="contents">
      <div class="flex flex-col"><div data-prose-font=""><p>${text}</p></div></div>
    </div></div></div>
  </div></div>`;

const assistant = (key: string, text: string): string => `
  <div data-testid="transcript-row"><div role="article" data-message-count="1">
    <div data-reply-scope=""><div data-testid="assistant-message" data-turn-key="${key}" data-is-streaming="false">
      <h3 class="sr-only">Claude</h3>
      <div data-transcript-engine-root=""><div data-engine-styled=""><div data-prose-font="">
        <div data-alluvium=""><p>${text}</p></div>
      </div></div></div>
    </div></div>
  </div></div>`;

function parse(rows: string) {
  const html = `<!DOCTYPE html><html><body>
    <div data-testid="epitaxy-virtual-transcript" data-autoscroll-container="">
      <div role="feed" aria-label="Chat messages"><div data-testid="transcript-rows">${rows}</div></div>
    </div></body></html>`;
  const doc = new JSDOM(html, { url: 'https://claude.ai/code/project/chan_TEST' }).window.document;
  return new ClaudeParser(doc).parse();
}

describe('Claude project transcript (2026-12)', () => {
  it('reads the question and the answer text', () => {
    const result = parse(
      user('u1', 'Which bulbs flower first?') + assistant('a1', 'Snowdrops, then crocuses.')
    );

    expect(result.conversation?.pairs.map((p) => [p.question.content, p.answer.content])).toEqual([
      ['Which bulbs flower first?', 'Snowdrops, then crocuses.'],
    ]);
    expect(result.warnings).toBeUndefined();
  });

  it('keeps every assistant message that answers one question, in order', () => {
    const result = parse(
      user('u1', 'Plan the bed.') +
        assistant('a1', 'Starting now.') +
        assistant('a2', 'Done: three rows of tulips.') +
        user('u2', 'And the border?') +
        assistant('a3', 'Lavender.')
    );

    expect(result.conversation?.pairs.map((p) => [p.question.content, p.answer.content])).toEqual([
      ['Plan the bed.', 'Starting now.\n\nDone: three rows of tulips.'],
      ['And the border?', 'Lavender.'],
    ]);
  });

  it('names each pair after the turn key of its question', () => {
    const result = parse(user('u1', 'Q') + assistant('a1', 'A'));

    expect(result.conversation?.pairs[0]?.id).toBe('claude-turn-u1');
  });
});
