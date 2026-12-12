/**
 * Generated images (live check 2026-12): both ChatGPT and Gemini put the image
 * inside a <button>, which cleanup strips, and ChatGPT's image-only reply has
 * no assistant unit at all. Fixtures are synthetic.
 */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { ChatGPTParser } from '../../../../src/core/parsers/chatgpt/parser';
import { GeminiParser } from '../../../../src/core/parsers/gemini/parser';
import { HtmlContentParser } from '../../../../src/core/services/html-content-parser';

const load = (path: string, url: string) =>
  new JSDOM(readFileSync(`tests/fixtures/dom-snapshots/${path}`, 'utf8'), { url }).window.document;

describe('generated images survive parsing', () => {
  it('ChatGPT: an image-only reply becomes its own pair carrying the image', () => {
    const result = new ChatGPTParser(
      load('chatgpt/image-gen-2026-12.html', 'https://chatgpt.com/c/x')
    ).parse();
    const pairs = result.conversation!.pairs;
    expect(pairs).toHaveLength(2);
    expect(pairs[0]!.question.content).toContain('lighthouse');
    expect(pairs[0]!.answer.metadata?.images).toEqual([
      expect.objectContaining({ alt: 'Pixel-art lighthouse at dusk', width: 1024, height: 1024 }),
    ]);
    expect(pairs[1]!.answer.content).toContain('Dusk Beacon');
  });

  it('Gemini: the image inside its button stays in the answer', () => {
    const result = new GeminiParser(
      load('gemini/image-gen-2026-12.html', 'https://gemini.google.com/app/x')
    ).parse();
    const blocks = HtmlContentParser.parse(result.conversation!.pairs[0]!.answer.htmlContent ?? '');
    expect(blocks).toContainEqual(
      expect.objectContaining({ type: 'image', alt: 'Pixel-art cottage on a hill' })
    );
  });
});
