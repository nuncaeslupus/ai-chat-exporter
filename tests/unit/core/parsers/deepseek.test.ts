/**
 * DeepSeek parser, on an invented chat laid out like the live page
 * (chat.deepseek.com, measured 2026-12-23).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { DeepSeekParser } from '../../../../src/core/parsers/deepseek';
import { detectParser } from '../../../../src/core/parsers';
import { HtmlContentParser } from '../../../../src/core/services/html-content-parser';
import type { QAPair } from '../../../../src/core/types';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

const HTML = readFileSync('tests/fixtures/dom-snapshots/deepseek/chat-2026-12.html', 'utf8');
const URL_ = 'https://chat.deepseek.com/a/chat/s/fixture';

const page = (html = HTML, url = URL_): Document => new JSDOM(html, { url }).window.document;

describe('DeepSeekParser', () => {
  let doc: Document;
  let pairs: QAPair[];
  beforeEach(() => {
    doc = page();
    pairs = new DeepSeekParser(doc).parse().conversation!.pairs;
  });

  it('is picked for DeepSeek chats only', () => {
    expect(detectParser(doc)?.platformInfo.id).toBe('deepseek');
    expect(new DeepSeekParser(page(HTML, 'https://www.deepseek.com/')).canParse()).toBe(false);
    expect(new DeepSeekParser(page('<p>new chat</p>')).canParse()).toBe(false);
  });

  it('pairs every question with its answer, without warnings or drift', () => {
    const result = new DeepSeekParser(doc).parse();
    expect(pairs.map((p) => p.id)).toEqual([
      'deepseek-1',
      'deepseek-3',
      'deepseek--4',
      'deepseek--6',
    ]);
    expect(pairs.every((p) => p.question.content && p.answer.content)).toBe(true);
    expect(result.warnings).toBeUndefined();
    expect(result.drift).toBeUndefined();
  });

  it('takes the title from the page title, and not the one of an unnamed chat', () => {
    expect(new DeepSeekParser(doc).getTitle()).toBe('Moon tomato guide');
    doc.title = 'DeepSeek - Into the Unknown';
    expect(new DeepSeekParser(doc).getTitle()).toBe('DeepSeek Conversation');
  });

  it('leaves out the reasoning, the search steps and the buttons', () => {
    const all = pairs.map((p) => `${p.answer.content} ${p.answer.htmlContent}`).join(' ');
    expect(all).not.toMatch(/Reasoning|Thought for|web pages|Copy|Download|Fullscreen/);
  });

  it('reads code with its language and lines, and Mermaid from its Code tab', () => {
    const code = HtmlContentParser.parse(pairs[0]!.answer.htmlContent!).filter(
      (b) => b.type === 'code'
    );
    expect(code).toEqual([
      {
        type: 'code',
        language: 'python',
        code: 'def water(day):\n    dose = 0.2\n    return dose',
      },
      { type: 'code', language: 'mermaid', code: 'flowchart LR\nA[Seed] --> B[Grow]' },
    ]);
  });

  it('says so when a diagram is still a drawing, without its loose labels', () => {
    expect(pairs[0]!.answer.content).toContain('[Diagram]');
    expect(pairs[0]!.answer.content).not.toContain('Pebble');
  });

  it('tells a formula on its own line from one in the text', () => {
    const html = pairs[0]!.answer.htmlContent!;
    expect(html).toContain('<span data-math-display="inline">$g=1.62$</span>');
    expect(html).toContain('<span data-math-display="block">$$0.6 \\div 4=0.15$$</span>');
  });

  it('keeps table rows and task boxes', () => {
    const blocks = HtmlContentParser.parse(pairs[0]!.answer.htmlContent!);
    expect(blocks.find((b) => b.type === 'table')).toBeDefined();
    expect(pairs[0]!.answer.content).toMatch(/☑\s+Done item/);
  });

  it('links citations and lists each cited page once', () => {
    const answer = pairs[1]!.answer;
    expect(answer.content).toBe('The largest moon tomato weighed 7 kg.[1] It was silver.[1][2]');
    expect(answer.metadata?.webSearches?.[0]?.results).toEqual([
      { title: 'example.com', url: 'https://www.example.com/tomato', domain: 'example.com' },
      { title: 'example.org', url: 'https://example.org/silver', domain: 'example.org' },
    ]);
  });

  it('keeps the line breaks and literal tags of a question, and names its file', () => {
    const { content, htmlContent } = pairs[2]!.question;
    expect(htmlContent).toContain('notes.</p><p>How many &lt;b&gt;silver&lt;/b&gt;');
    expect(content).toMatch(/notes\.\s+How many <b>silver<\/b> tomatoes\?/);
    expect(content).toMatch(/\[Attached: moon-tomato-notes\.txt\]$/);
  });

  it('exports an attached picture as a picture', () => {
    expect(pairs[3]!.question.content).toBe('What does the sign say?');
    expect(pairs[3]!.question.metadata?.media).toEqual([
      {
        kind: 'image',
        src: 'https://chat.deepseek.com/example/tomato-sign.png',
        alt: 'tomato-sign.png',
      },
    ]);
  });

  it('names a picture it cannot read instead of exporting a dead blob: link', () => {
    doc.querySelector('img[alt="tomato-sign.png"]')!.setAttribute('src', 'blob:https://x/1');
    const { question } = new DeepSeekParser(doc).parse().conversation!.pairs[3]!;
    expect(question.metadata?.media).toBeUndefined();
    expect(question.content).toContain('[Attached: tomato-sign.png]');
  });

  it('keeps a question that has no answer yet', () => {
    doc.querySelector('[data-virtual-list-item-key="8"]')!.remove();
    const last = new DeepSeekParser(doc).parse().conversation!.pairs[3]!;
    expect(last.question.content).toBe('What does the sign say?');
    expect(last.answer.content).toBe('');
  });

  it('skips an answer whose question is scrolled away, and reports its length', () => {
    const rows = [...doc.querySelectorAll('[data-virtual-list-item-key]')];
    expect(new DeepSeekParser(doc).looseAnswerLength()).toBe(0);
    rows.slice(0, 5).forEach((row) => {
      row.remove();
    });
    rows[6]!.remove();
    rows[7]!.remove();
    expect(new DeepSeekParser(doc).parse().conversation!.pairs).toEqual([]);
    expect(new DeepSeekParser(doc).looseAnswerLength()).toBe('Silver tomatoes: 7'.length);
  });

  it('does not take an answer that has not started for a question', () => {
    // Live 2026-12-23: right after sending, the row is an empty message.
    const row = doc.querySelector('[data-virtual-list-item-key="8"]')!;
    row.innerHTML = '<div class="ds-message"><div></div></div>';
    const parser = new DeepSeekParser(doc);
    const now = parser.parse().conversation!.pairs;
    expect(now).toHaveLength(4);
    expect(now[3]!.question.content).toBe('What does the sign say?');
    expect(doc.querySelector(parser.selectors.custom.streamingTurn)).not.toBeNull();
  });

  it('keeps an exchange stopped while reasoning, with no answer text', () => {
    const row = doc.querySelector('[data-virtual-list-item-key="8"]')!;
    row.querySelector('.ds-assistant-message-main-content')!.remove();
    const parser = new DeepSeekParser(doc);
    const now = parser.parse().conversation!.pairs;
    expect(now).toHaveLength(4);
    expect(now[3]!.answer.content).toBe('');
    expect(doc.querySelector(parser.selectors.custom.streamingTurn)).toBeNull();
  });

  it('reads a question that is only a file', () => {
    doc
      .querySelector('[data-virtual-list-item-key="-4"] .ds-collapsible-text')!
      .parentElement!.remove();
    const now = new DeepSeekParser(doc).parse().conversation!.pairs;
    expect(now).toHaveLength(4);
    expect(now[2]!.question.content).toBe('[Attached: moon-tomato-notes.txt]');
    expect(now[2]!.answer.content).toBe('Silver tomatoes: 7');
  });

  it('knows an answer is being written until its action bar is there', () => {
    const selector = new DeepSeekParser(doc).selectors.custom.streamingTurn;
    expect(doc.querySelector(selector)).toBeNull();
    doc.querySelector('[data-virtual-list-item-key="8"] > .ds-message + *')!.remove();
    expect(doc.querySelector(selector)).not.toBeNull();
  });
});
