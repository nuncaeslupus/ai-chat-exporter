/**
 * DeepSeek mounts only the rows near the screen and hides a diagram's source
 * behind a tab (measured live 2026-12-23): both need the page to be driven.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { DeepSeekParser } from '../../../../src/core/parsers/deepseek';
import { parseAllTurns } from '../../../../src/extension/content/scroll-to-load';
import { setMockUrl } from '../../../setup/vitest.setup';
import { waitForChat } from '../../../../src/extension/content/chat-ready';

const HTML = readFileSync('tests/fixtures/dom-snapshots/deepseek/chat-2026-12.html', 'utf8');
const ROW = 1000;
const VIEW = 1200;

let scroller: HTMLElement;
let rows: HTMLElement[];
let presses = 0;

/** Mount only the rows on screen, like the page does. */
function virtualize(): void {
  const list = document.querySelector('.ds-virtual-list-visible-items')!;
  rows = [...list.children] as HTMLElement[];
  scroller = document.querySelector('.ds-virtual-list')!;
  // The source is taller than the drawing it replaces.
  const height = (): number =>
    rows.length * ROW + (rows[1]!.querySelector('pre[data-source]') ? 400 : 0);
  let top = 0;
  Object.defineProperty(scroller, 'scrollHeight', { get: height });
  Object.defineProperty(scroller, 'clientHeight', { value: VIEW });
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, height() - VIEW));
      list.replaceChildren(...rows.filter((_, i) => (i + 1) * ROW > top && i * ROW < top + VIEW));
    },
  });
  scroller.scrollTop = height();
}

const drawn = (): Element =>
  rows[1]!.querySelector('.md-code-block:has(.mermaid-svg), .md-code-block[data-was-drawn]')!;

/** A tab that swaps the drawing for its source when it is pressed. */
function wireDiagram(): void {
  const block = drawn();
  block.setAttribute('data-was-drawn', '');
  const [diagram, code] = [...block.querySelectorAll('[role="tab"]')];
  const drawing = block.querySelector('.kvfysmfp')!;
  const source = document.createElement('pre');
  source.setAttribute('data-source', '');
  source.textContent = 'flowchart LR\nPebble --> Shine';
  const show = (tab: Element, on: Element, off: Element): void => {
    tab.addEventListener('mousedown', () => {
      off.replaceWith(on);
      diagram!.setAttribute('aria-selected', String(tab === diagram));
      code!.setAttribute('aria-selected', String(tab === code));
    });
  };
  show(diagram!, drawing, source);
  show(code!, source, drawing);
  presses = 0;
  code!.addEventListener('mousedown', () => {
    presses += 1;
  });
}

describe('DeepSeek page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setMockUrl('https://chat.deepseek.com/a/chat/s/fixture');
    document.documentElement.innerHTML = HTML.replace(/^[\s\S]*?<html>|<\/html>/g, '');
    virtualize();
    wireDiagram();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.innerHTML = '';
  });

  it('collects every exchange of a chat that is only partly mounted', async () => {
    const parser = new DeepSeekParser(document);
    expect(parser.parse().conversation!.pairs).toHaveLength(1);
    const pass = parseAllTurns(parser);
    await vi.runAllTimersAsync();
    const pairs = (await pass).conversation!.pairs;
    expect(pairs.map((p) => p.id)).toEqual([
      'deepseek-1',
      'deepseek-3',
      'deepseek--4',
      'deepseek--6',
    ]);
    expect(pairs.every((p) => p.answer.content)).toBe(true);
  });

  it("reads a diagram's source and puts the drawing back", async () => {
    const pass = parseAllTurns(new DeepSeekParser(document));
    await vi.runAllTimersAsync();
    const answer = (await pass).conversation!.pairs[0]!.answer;
    expect(answer.htmlContent).toContain('Pebble --&gt; Shine');
    expect(answer.content).not.toContain('[Diagram]');
    // Once for the whole walk: every switch changes the height, and the page
    // moves the scroll position in return.
    expect(presses).toBe(1);
    scroller.scrollTop = 0;
    expect(rows[1]!.querySelector('.mermaid-svg')).not.toBeNull();
  });

  it('leaves the reader where they were, with a diagram on screen', async () => {
    scroller.scrollTop = 900;
    const pass = parseAllTurns(new DeepSeekParser(document));
    await vi.runAllTimersAsync();
    await pass;
    expect(scroller.scrollTop).toBe(900);
  });

  it('takes a chat opened inside one very long answer as ready', async () => {
    document.querySelector('.ds-virtual-list-visible-items')!.replaceChildren(rows[7]!);
    const ready = waitForChat('fixture', () => new DeepSeekParser(document));
    await vi.runAllTimersAsync();
    expect(await ready).toBe(true);
  });
});
