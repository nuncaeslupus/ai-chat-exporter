/**
 * Fuzz test: HtmlContentParser.parse is fed captured chatbot HTML, which is
 * untrusted. Arbitrary and garbled markup must always yield an array of blocks
 * and never throw.
 */

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { HtmlContentParser } from '../../../../src/core/services/html-content-parser';

const TAGS = [
  'p',
  'div',
  'pre',
  'code',
  'h1',
  'h3',
  'ul',
  'ol',
  'li',
  'blockquote',
  'table',
  'tr',
  'td',
  'img',
  'a',
  'span',
  'b',
  'br',
  'hr',
  'svg',
  'math',
];

const tagArb = fc.constantFrom(...TAGS);
const markupArb = fc
  .array(
    fc.oneof(
      fc.string(),
      tagArb.map((t) => `<${t}>`),
      tagArb.map((t) => `</${t}>`),
      tagArb.map((t) => `<${t} class="x" href="javascript:1" src="data:,">`),
      fc.constantFrom('<', '>', '&', '&#0;', '&#x110000;', '<!--', '-->', '<![CDATA[', '\u0000')
    ),
    { maxLength: 40 }
  )
  .map((parts) => parts.join(''));

describe('HtmlContentParser fuzz', () => {
  it('never throws and returns an array for arbitrary strings', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (html) => {
        expect(Array.isArray(HtmlContentParser.parse(html))).toBe(true);
      }),
      { numRuns: 200 }
    );
  });

  it('never throws and returns an array for garbled markup', () => {
    fc.assert(
      fc.property(markupArb, (html) => {
        expect(Array.isArray(HtmlContentParser.parse(html))).toBe(true);
      }),
      { numRuns: 200 }
    );
  });
});
