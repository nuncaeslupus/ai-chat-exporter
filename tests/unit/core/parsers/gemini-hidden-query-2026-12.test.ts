/**
 * Live check 2026-12-15: Gemini marks the visible question line aria-hidden
 * and repeats it in a visually hidden "You said ..." heading. Fixture is
 * synthetic.
 */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { GeminiParser } from '../../../../src/core/parsers/gemini/parser';

describe('Gemini aria-hidden question line (2026-12)', () => {
  it('keeps the question text once, without the screen-reader label', () => {
    const doc = new JSDOM(
      readFileSync('tests/fixtures/dom-snapshots/gemini/hidden-query-2026-12.html', 'utf8'),
      { url: 'https://gemini.google.com/app/x' }
    ).window.document;
    const result = new GeminiParser(doc).parse();
    const pair = result.conversation!.pairs[0]!;
    expect(pair.question.content).toBe('Why do penguins build two towers?');
    expect(pair.answer.content).toContain('one for fish');
    expect(result.warnings).toBeUndefined();
  });
});
