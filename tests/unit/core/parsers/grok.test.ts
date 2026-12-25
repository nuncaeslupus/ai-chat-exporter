/**
 * Grok parser, on an invented chat laid out like the live page
 * (grok.com, measured 2026-12-23).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { GrokParser } from '../../../../src/core/parsers/grok';
import { detectParser, parserRegistry } from '../../../../src/core/parsers';
import { PARSER_LOADERS, loadDetector } from '../../../../src/core/parsers/load-detector';
import { HtmlContentParser } from '../../../../src/core/services/html-content-parser';
import type { QAPair } from '../../../../src/core/types';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

const HTML = readFileSync('tests/fixtures/dom-snapshots/grok/chat-2026-12.html', 'utf8');
const URL_ = 'https://grok.com/c/fixture';

const page = (html = HTML, url = URL_): Document => new JSDOM(html, { url }).window.document;
const row = (doc: Document, id: string): Element =>
  doc.getElementById(`response-${id}`)!.closest('[data-plane-row]')!;

describe('GrokParser', () => {
  let doc: Document;
  let pairs: QAPair[];
  const parse = (): QAPair[] => new GrokParser(doc).parse().conversation!.pairs;
  beforeEach(() => {
    doc = page();
    pairs = parse();
  });

  it('is picked for Grok chats only', () => {
    expect(detectParser(doc)?.platformInfo.id).toBe('grok');
    expect(new GrokParser(page(HTML, 'https://grok.com.example.org/c/1')).canParse()).toBe(false);
    expect(new GrokParser(page('<p>new chat</p>')).canParse()).toBe(false);
  });

  it("pairs questions and answers by the API's ids, without warnings or drift", () => {
    const result = new GrokParser(doc).parse();
    expect(pairs.map((p) => [p.question.id, p.answer.id])).toEqual(
      [1, 2, 3, 4, 5].map((i) => [`q${i}`, `a${i}`])
    );
    expect(result.warnings).toBeUndefined();
    expect(result.drift).toBeUndefined();
  });

  it('takes the title from the page title, and not the one of an unnamed chat', () => {
    expect(new GrokParser(doc).getTitle()).toBe('Pebble garden guide');
    doc.title = 'Grok';
    expect(new GrokParser(doc).getTitle()).toBe('Grok Conversation');
  });

  it('keeps the lines of a question', () => {
    expect(pairs[0]!.question.htmlContent).toBe(
      '<p>Write a pebble guide.</p><p>Keep it short, see https://example.com</p>'
    );
  });

  it('leaves out the reasoning, the speaker names and the buttons', () => {
    const all = pairs.map((p) => `${p.question.htmlContent} ${p.answer.htmlContent}`).join(' ');
    expect(all).not.toMatch(/Thought for|sources|Copy|Edit message|Download|turn-heading|<svg/);
  });

  it('reads code with its language and lines, and marks a diagram', () => {
    const code = HtmlContentParser.parse(pairs[0]!.answer.htmlContent!).filter(
      (b) => b.type === 'code'
    );
    expect(code).toEqual([
      expect.objectContaining({
        language: 'python',
        code: 'def shine(pebble):\n    return pebble * 2',
      }),
      expect.objectContaining({ language: 'mermaid', code: '[Diagram]' }),
    ]);
  });

  it("keeps a link's text, without the site's icon", () => {
    expect(pairs[0]!.answer.content).toContain('see supplies.');
    expect(pairs[0]!.answer.htmlContent).not.toContain('favicon');
  });

  it('keeps which items of a checklist are done', () => {
    expect(pairs[0]!.answer.content).toContain('☐ Buy brush\n☑ Clear table');
  });

  it('puts a display formula on its own line', () => {
    expect(pairs[0]!.answer.content).toMatch(/ here\.\n\$\$s = m n\$\$\nEnd of the guide\.$/);
  });

  it('reads inline and display formulas once', () => {
    expect(pairs[0]!.answer.htmlContent).toContain('$w = m g$');
    expect(pairs[0]!.answer.htmlContent).toContain('$$s = m n$$');
  });

  it("keeps Grok's own note for an answer stopped before it began", () => {
    expect(pairs[2]!.answer.content).toBe('The request was interrupted by the user.');
  });

  it('embeds attached pictures and names attached files', () => {
    expect(pairs[3]!.question.content).toBe(
      'Refer to the following content:\n\n[Attached: pebble-notes.txt]'
    );
    expect(pairs[3]!.question.metadata?.media).toEqual([
      { kind: 'image', src: 'https://assets.grok.com/users/u/f/content', alt: 'red-square.png' },
    ]);
  });

  it('reads a generated picture once, also while its tile is still empty', () => {
    const picture =
      '<p><img src="https://assets.grok.com/users/u/generated/g/image.jpg" alt="a smiling pebble"></p>';
    const count = (): number => pairs[4]!.answer.htmlContent!.split('<img').length - 1;
    expect(pairs[4]!.answer.htmlContent).toContain(picture);
    expect(count()).toBe(1);
    doc.querySelector('[data-generated-image-tile] img')!.remove();
    pairs = parse();
    expect(pairs[4]!.answer.htmlContent).toContain(picture);
    expect(count()).toBe(1);
  });

  it('leaves out a question whose answer is not drawn yet', () => {
    row(doc, 'a2').replaceChildren();
    expect(parse().map((p) => p.question.id)).toEqual(['q1', 'q3', 'q4', 'q5']);
  });

  it('measures an answer whose question is not on the page', () => {
    expect(new GrokParser(doc).looseAnswerLength()).toBe(0);
    doc.querySelectorAll('[data-user-message-row]').forEach((el) => {
      el.closest('[data-plane-row]')!.remove();
    });
    const parser = new GrokParser(doc);
    expect(parser.looseAnswerLength()).toBeGreaterThan(0);
    expect(parser.parse().warnings).toBeUndefined();
  });
});

describe('loadDetector', () => {
  it('has a loader for every registered parser, and finds it by address', async () => {
    expect(Object.keys(PARSER_LOADERS)).toEqual([...parserRegistry.keys()]);
    expect((await loadDetector(page()))()?.platformInfo.id).toBe('grok');
    expect((await loadDetector(page('<p>new chat</p>')))()).toBeNull();
    expect((await loadDetector(page(HTML, 'https://example.com/')))()).toBeNull();
    for (const [platform, load] of Object.entries(PARSER_LOADERS)) {
      expect(new (await load())(doc()).platformInfo.id).toBe(platform);
    }
  });
  const doc = (): Document => page('');
});
