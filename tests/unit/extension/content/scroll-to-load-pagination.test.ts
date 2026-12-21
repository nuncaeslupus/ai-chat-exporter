/**
 * Scroll-to-load on paginating platforms (Gemini, ChatGPT).
 *
 * Both open a long conversation with only its latest 10 turns and fetch an
 * older page each time the chat scroller reaches the top: 2.6-2.9 s later on
 * Gemini, 0.6-1.4 s on ChatGPT (measured live 2026-12-21). Exports held only
 * the latest page. The fixture fakes that: a scroller that prepends the next
 * older page `FETCH_MS` after its `scrollTop` reaches 0, keeping the user's
 * view put. ChatGPT also virtualizes, so its variant mounts only what is in
 * view.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { GeminiParser } from '../../../../src/core/parsers/gemini';
import { ChatGPTParser } from '../../../../src/core/parsers/chatgpt';
import { GEMINI_SELECTORS } from '../../../../src/core/parsers/gemini/selectors';
import { parseAllTurns } from '../../../../src/extension/content/scroll-to-load';

const VIEWPORT = 1000;
const TURN_HEIGHT = 400;
const PAGE_SIZE = 10;
const FETCH_MS = 2700;
const WAIT_MS = GEMINI_SELECTORS.olderTurns!.waitMs;

function turnHtml(index: number): string {
  return `<div class="conversation-container">
    <user-query><user-query-content><p>question ${index}</p></user-query-content></user-query>
    <model-response><message-content><div class="markdown"><p>answer ${index}</p></div></message-content></model-response>
  </div>`;
}

/** A chat of `total` turns that opens on its latest page, as Gemini does. */
function chatgptTurnHtml(index: number): string {
  return `<div data-turn-key="t-${index}"><div data-content-search-unit-key="t-${index}:0:user">
      <div data-user-message-bubble=""><div class="whitespace-pre-wrap">question ${index}</div></div></div>
      <div data-content-search-unit-key="t-${index}:2:assistant">
      <div data-chatgpt-selection-message-id="a${index}"><div data-markdown-text-style="">
      <p>answer ${index}</p></div></div></div></div>`;
}

const CHATGPT_PAGE = `<!DOCTYPE html><html><body>
  <div class="thread-scroll-container" id="s"><main><div id="inner"></div></main></div>
</body></html>`;

function buildPaginated(
  total: number,
  chatgpt = false
): {
  doc: Document;
  scroller: HTMLElement;
  fetches: () => number;
} {
  const dom = chatgpt
    ? new JSDOM(CHATGPT_PAGE, { url: 'https://chatgpt.com/c/abc123' })
    : new JSDOM(
        `<!DOCTYPE html><html><body><chat-window>
          <infinite-scroller data-test-id="chat-history-container" id="s"></infinite-scroller>
        </chat-window></body></html>`,
        { url: 'https://gemini.google.com/app/abc123' }
      );
  const doc = dom.window.document;
  const scroller = doc.getElementById('s')!;
  const inner = doc.getElementById('inner') ?? scroller;
  let first = Math.max(0, total - PAGE_SIZE);
  let scrollTop = 0;
  let pending = false;
  let fetches = 0;
  const height = (): number => (total - first) * TURN_HEIGHT;
  // ChatGPT mounts only the turns in view; Gemini keeps every loaded turn.
  const render = (): void => {
    const top = chatgpt ? first + Math.floor(scrollTop / TURN_HEIGHT) : first;
    const end = chatgpt ? Math.min(total, top + Math.ceil(VIEWPORT / TURN_HEIGHT) + 1) : total;
    const html = chatgpt ? chatgptTurnHtml : turnHtml;
    inner.innerHTML = Array.from({ length: end - top }, (_, i) => html(top + i)).join('');
  };
  Object.defineProperty(scroller, 'clientHeight', { value: VIEWPORT, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { get: height, configurable: true });
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = Math.min(Math.max(next, 0), Math.max(0, height() - VIEWPORT));
      render();
      if (scrollTop === 0 && first > 0 && !pending) {
        pending = true;
        setTimeout(() => {
          const added = Math.min(PAGE_SIZE, first);
          first -= added;
          fetches += 1;
          scrollTop += added * TURN_HEIGHT;
          pending = false;
          render();
        }, FETCH_MS);
      }
    },
  });
  render();
  scroller.scrollTop = height();
  return { doc, scroller, fetches: () => fetches };
}

async function run(doc: Document, chatgpt = false): Promise<ReturnType<typeof parseAllTurns>> {
  const parser = chatgpt ? new ChatGPTParser(doc) : new GeminiParser(doc);
  const pass = parseAllTurns(parser, doc);
  await vi.advanceTimersByTimeAsync((FETCH_MS + WAIT_MS) * 20);
  return pass;
}

describe('scroll-to-load on Gemini', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('exports only the latest page without the pass', () => {
    const { doc } = buildPaginated(25);
    expect(new GeminiParser(doc).parse().conversation?.pairs).toHaveLength(PAGE_SIZE);
  });

  it('loads every older page before parsing', async () => {
    vi.useFakeTimers();
    const { doc, fetches } = buildPaginated(25);
    const result = await run(doc);
    const pairs = result.conversation?.pairs ?? [];
    expect(pairs.map((pair) => pair.question.content)).toEqual(
      Array.from({ length: 25 }, (_, i) => `question ${i}`)
    );
    expect(fetches()).toBe(2);
  });

  it('puts the user back on the turn they were reading', async () => {
    vi.useFakeTimers();
    const { doc, scroller } = buildPaginated(25);
    scroller.scrollTop = scroller.scrollHeight - VIEWPORT - TURN_HEIGHT;
    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    await run(doc);
    expect(scroller.scrollHeight - scroller.scrollTop).toBe(fromBottom);
  });

  it('leaves a conversation that fits on screen alone', async () => {
    vi.useFakeTimers();
    const { doc, fetches } = buildPaginated(2);
    const result = await run(doc);
    expect(result.conversation?.pairs).toHaveLength(2);
    expect(fetches()).toBe(0);
  });

  it('walks a virtualized ChatGPT chat through every older page', async () => {
    vi.useFakeTimers();
    const { doc, fetches } = buildPaginated(25, true);
    expect(new ChatGPTParser(doc).parse().conversation?.pairs.length).toBeLessThan(PAGE_SIZE);

    const result = await run(doc, true);

    expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual(
      Array.from({ length: 25 }, (_, i) => `question ${i}`)
    );
    expect(fetches()).toBe(2);
  });

  it('leaves a Gemini chat alone while an answer is being written', async () => {
    vi.useFakeTimers();
    const { doc, fetches } = buildPaginated(25);
    doc.querySelector('.markdown')!.setAttribute('aria-busy', 'true');
    const result = await run(doc);
    expect(fetches()).toBe(0);
    expect(result.conversation?.pairs).toHaveLength(PAGE_SIZE);
  });

  it('keeps the plain parse when the user switches chats during the load', async () => {
    vi.useFakeTimers();
    const { doc } = buildPaginated(25);
    setTimeout(() => doc.defaultView!.history.pushState(null, '', '/app/other'), FETCH_MS + 1);
    const result = await run(doc);
    expect(result.conversation?.pairs).toHaveLength(PAGE_SIZE);
  });
});
