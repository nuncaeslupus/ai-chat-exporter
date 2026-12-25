/** Gemini Canvas (live check 2026-12). Fixture is synthetic. */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { GeminiParser } from '../../../../src/core/parsers/gemini/parser';
import { HtmlContentParser } from '../../../../src/core/services/html-content-parser';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

const doc = new JSDOM(
  readFileSync('tests/fixtures/dom-snapshots/gemini/canvas-2026-12.html', 'utf8'),
  {
    url: 'https://gemini.google.com/app/x',
  }
).window.document;
const pairs = new GeminiParser(doc).parse().conversation!.pairs;

describe('Gemini Canvas', () => {
  it('exports a canvas in Code view as its title plus its source, lines in order', () => {
    const blocks = HtmlContentParser.parse(pairs[0]!.answer.htmlContent ?? '');
    expect(JSON.stringify(blocks)).toContain("Canvas: Barnaby's Pizza Poem");
    expect(blocks).toContainEqual({
      type: 'code',
      language: 'html',
      code: '<h1>Barnaby</h1>\n<p>Barnaby eats pineapple pie</p>',
    });
  });

  it('says how to include a canvas left in Preview', () => {
    expect(pairs[1]!.answer.content).toContain('Canvas: Second Poem');
    expect(pairs[1]!.answer.content).toContain('switch the canvas to Code');
  });
});
