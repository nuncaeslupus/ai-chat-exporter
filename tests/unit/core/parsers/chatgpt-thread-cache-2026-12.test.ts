/**
 * Live check 2026-12-15: chatgpt.com keeps chats viewed earlier mounted but
 * hidden, and web citations moved to `a[data-testid="chatgpt-citation"]`.
 * Fixture is synthetic.
 */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { ChatGPTParser } from '../../../../src/core/parsers/chatgpt/parser';

const parse = () =>
  new ChatGPTParser(
    new JSDOM(
      readFileSync('tests/fixtures/dom-snapshots/chatgpt/thread-cache-2026-12.html', 'utf8'),
      {
        url: 'https://chatgpt.com/c/x',
      }
    ).window.document
  ).parse();

describe('ChatGPT 2026-12 thread cache and citations', () => {
  it('exports only the visible chat, not hidden cached ones', () => {
    const result = parse();
    const pairs = result.conversation!.pairs;
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.question.content).toContain('moon');
    expect(result.conversation!.model).toBe('new-model');
    expect(result.drift).toBeUndefined();
  });

  it('reads chatgpt-citation anchors as web sources, without tracking params', () => {
    const answer = parse().conversation!.pairs[0]!.answer;
    expect(answer.metadata?.webSearches?.[0]?.results).toEqual([
      { title: 'Cheese Facts', url: 'https://cheese.example/moon', domain: 'cheese.example' },
    ]);
  });

  it('does not file citation favicons as message images', () => {
    const answer = parse().conversation!.pairs[0]!.answer;
    expect(answer.metadata?.images ?? []).toHaveLength(0);
    expect(answer.content).toContain('mostly rock');
    expect(answer.content).not.toContain('+2');
  });
});
