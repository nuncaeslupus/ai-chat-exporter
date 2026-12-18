/**
 * Live check 2026-12-18: an edited ChatGPT question carries a "See versions"
 * button and only the current version is mounted. Fixture is synthetic.
 */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { ChatGPTParser } from '../../../../src/core/parsers/chatgpt/parser';

const parse = () =>
  new ChatGPTParser(
    new JSDOM(
      readFileSync('tests/fixtures/dom-snapshots/chatgpt/edited-message-2026-12.html', 'utf8'),
      { url: 'https://chatgpt.com/c/x' }
    ).window.document
  ).parse();

describe('ChatGPT 2026-12 edited question', () => {
  it('exports the version on screen as one exchange', () => {
    const pairs = parse().conversation!.pairs;
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.question.content).toBe('Name three snacks a pirate llama would pack.');
    expect(pairs[0]!.answer.content).toContain('treasure toffee');
  });

  it('keeps button labels and the version counter out of the text', () => {
    const { question, answer } = parse().conversation!.pairs[0]!;
    for (const text of [question.content, answer.content]) {
      expect(text).not.toMatch(/2\/2|See versions|Edit|Copy|Read/);
    }
  });
});
