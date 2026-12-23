/**
 * Scroll-to-load tests (t-339c7d74).
 *
 * chatgpt.com and claude.ai virtualize conversation turns: nodes are mounted
 * and unmounted as the viewport moves, so a single parse only ever sees the
 * rendered window and the export silently drops the rest. Measured live on
 * 2026-11-13: 4 of 6 ChatGPT message units in the DOM at rest, 2 of 6 scrolled
 * to the top.
 *
 * The fixture below is that behaviour in miniature -- a scroller that mounts
 * only the turns intersecting its viewport and unmounts everything else -- so
 * the first test fails on an un-scrolled parse by construction.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { ClaudeParser } from '../../../../src/core/parsers/claude';
import { ChatGPTParser } from '../../../../src/core/parsers/chatgpt';
import { GrokParser } from '../../../../src/core/parsers/grok';
import type { IParser, QAPair } from '../../../../src/core/types';
import {
  parseAllTurns,
  MAX_SCROLL_STEPS,
  PENDING_TURN_MS,
  SETTLE_MS,
} from '../../../../src/extension/content/scroll-to-load';

/** Scroller viewport height, in fixture pixels. */
const VIEWPORT = 1000;
/** Height of one turn, so a viewport holds three of them (and two pairs). */
const TURN_HEIGHT = 400;

// One scroller carrying both platforms' `custom.scrollContainer` classes, and a
// `<main>` so ChatGPT's `conversationContainer` resolves. `findScroller` reads
// the selector off the parser it is given, so neither platform sees the other's.
const PAGE = `<!DOCTYPE html><html><body>
  <div class="overflow-y-auto overflow-x-hidden pt-6 flex-1 thread-scroll-container" id="scroller">
    <main><div id="inner"></div></main>
  </div>
</body></html>`;

function turnHtml(index: number): string {
  const pair = Math.floor(index / 2);
  return index % 2 === 0
    ? `<div data-test-render-count="1"><div class="mb-1 mt-6 group"><div data-testid="user-message">
         <p class="whitespace-pre-wrap break-words">question ${pair}</p></div></div></div>`
    : `<div data-test-render-count="1"><div data-is-streaming="false"><div class="font-claude-response">
         <div class="standard-markdown"><p>answer ${pair}</p></div></div></div></div>`;
}

/**
 * One ChatGPT message unit, mountable on its own.
 *
 * ChatGPT unmounts message UNITS, not whole `[data-turn-key]` exchanges (4 of 6
 * units in the DOM at rest, measured live), so a window's top edge lands
 * between a question and its answer rather than between exchanges. Two units
 * of the same exchange carry the same turn key, as the live page does.
 */
function chatgptUnitHtml(index: number): string {
  const pair = Math.floor(index / 2);
  return index % 2 === 0
    ? `<div data-turn-key="t-${pair}"><div data-content-search-unit-key="t-${pair}:0:user">
         <div data-user-message-bubble=""><div class="whitespace-pre-wrap">question ${pair}</div>
       </div></div></div>`
    : `<div data-turn-key="t-${pair}"><div data-content-search-unit-key="t-${pair}:2:assistant">
         <div data-chatgpt-selection-message-id="a${pair}"><div data-markdown-text-style="">
         <p>answer ${pair}</p></div></div></div></div>`;
}

/**
 * A scroller that mounts only the turns intersecting its viewport.
 *
 * `mount` decides what the `scrollTop` getter's current value renders, so a
 * test can swap virtualization for "always the same turn" (termination) or
 * "a brand new turn every step" (the cap).
 */
function buildScroller(
  options: { contentHeight: number; mount: (scrollTop: number) => string },
  url = 'https://claude.ai/chat/abc123',
  page = PAGE
): { doc: Document; scroller: HTMLElement } {
  const dom = new JSDOM(page, { url });
  const doc = dom.window.document;
  const scroller = doc.getElementById('scroller')!;
  const inner = doc.getElementById('inner')!;
  const maxScrollTop = Math.max(0, options.contentHeight - VIEWPORT);
  let scrollTop = 0;
  const render = (): void => {
    inner.innerHTML = options.mount(scrollTop);
  };
  Object.defineProperty(scroller, 'clientHeight', { value: VIEWPORT, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', {
    value: options.contentHeight,
    configurable: true,
  });
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = Math.min(Math.max(next, 0), maxScrollTop);
      render();
    },
  });
  render();
  return { doc, scroller };
}

/** The virtualized conversation: `total` turns, only the visible ones mounted. */
function buildVirtualized(
  total: number,
  html: (index: number) => string = turnHtml,
  url?: string,
  page?: string
): { doc: Document; scroller: HTMLElement } {
  return buildScroller(
    {
      contentHeight: total * TURN_HEIGHT,
      mount: (scrollTop) => {
        const first = Math.floor(scrollTop / TURN_HEIGHT);
        const last = Math.floor((scrollTop + VIEWPORT - 1) / TURN_HEIGHT);
        return Array.from({ length: total }, (_, index) => index)
          .filter((index) => index >= first && index <= last)
          .map(html)
          .join('');
      },
    },
    url,
    page
  );
}

/** Drive the pass to completion under fake timers. */
async function run(parser: IParser, doc: Document) {
  const pending = parseAllTurns(parser, doc);
  await vi.advanceTimersByTimeAsync(SETTLE_MS * (MAX_SCROLL_STEPS + 5));
  return pending;
}

/**
 * A pair as a parser hands it over: `id` is the exchange's identity across
 * windows (ChatGPT's own `data-turn-key`), which is what tells one exchange
 * seen twice from two exchanges that read alike.
 */
const pair = (id: string, question: string, answer: string): QAPair =>
  ({
    id,
    index: 0,
    question: { id: `q-${id}`, role: 'user', content: question, timestamp: new Date(0) },
    answer: { id: `a-${id}`, role: 'assistant', content: answer, timestamp: new Date(0) },
  }) as QAPair;

describe('scroll-to-load', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('collects turns that were never simultaneously mounted', async () => {
    vi.useFakeTimers();
    const { doc, scroller } = buildVirtualized(6);
    const parser = new ClaudeParser(doc);

    // The bug, pinned: at rest only part of the conversation is in the DOM,
    // and no scroll position holds all six turns at once.
    expect(doc.querySelectorAll('div[data-test-render-count]').length).toBeLessThan(6);
    expect(parser.parse().conversation?.pairs.length).toBeLessThan(3);
    expect(scroller.scrollTop).toBe(0);

    const result = await run(parser, doc);

    expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual([
      'question 0',
      'question 1',
      'question 2',
    ]);
    expect(result.conversation?.pairs.map((pair) => pair.answer.content)).toEqual([
      'answer 0',
      'answer 1',
      'answer 2',
    ]);
    expect(result.conversation?.pairs.map((pair) => pair.index)).toEqual([0, 1, 2]);
  });

  it("does not carry the partial window's drift report onto the stitched result", async () => {
    vi.useFakeTimers();
    const { doc } = buildVirtualized(6);
    const parser = new ClaudeParser(doc);
    const parse = parser.parse.bind(parser);
    // Only the plain parse -- the first call -- saw the partial window and
    // reported it; the walk disproves that by finding every turn.
    const drift = {
      fingerprint: 'abc',
      platform: 'claude',
      extensionVersion: '0',
      buildTarget: 'chrome' as const,
      detectedAt: '2026-11-22',
      selectorFindings: [],
      sanityFindings: [{ rule: 'turns-dropped' as const, detail: 'partial window' }],
    };
    let calls = 0;
    vi.spyOn(parser, 'parse').mockImplementation(() => {
      const result = parse();
      calls += 1;
      return calls === 1 ? { ...result, drift } : result;
    });

    const result = await run(parser, doc);

    expect(result.conversation?.pairs).toHaveLength(3);
    expect(result.drift).toBeUndefined();
  });

  it('keeps the drift report when the walk finds no exchange either', async () => {
    vi.useFakeTimers();
    const { doc } = buildVirtualized(6);
    const parser = new ClaudeParser(doc);
    const parse = parser.parse.bind(parser);
    // A broken selector: every window, at rest and during the walk, parses to
    // nothing. The walk has no evidence against the report, so it stays.
    const drift = {
      fingerprint: 'abc',
      platform: 'claude',
      extensionVersion: '0',
      buildTarget: 'chrome' as const,
      detectedAt: '2026-11-22',
      selectorFindings: [],
      sanityFindings: [{ rule: 'turns-dropped' as const, detail: 'selector broke' }],
    };
    vi.spyOn(parser, 'parse').mockImplementation(() => {
      const result = parse();
      return result.conversation === undefined
        ? result
        : { ...result, conversation: { ...result.conversation, pairs: [] }, drift };
    });

    const result = await run(parser, doc);

    expect(result.conversation?.pairs).toHaveLength(0);
    expect(result.drift).toEqual(drift);
  });

  it('finds the 2026-12 Claude scroller, which carries no overflow class', async () => {
    vi.useFakeTimers();
    // Probed live on claude.ai 2026-12-18: the only scrollable element is
    // `div[data-autoscroll-container]` with no `overflow-*` utility class, and
    // turns are `#transcript-row > article > #assistant-message` /
    // `#user-message` -- no `data-test-render-count`. The class-only selector
    // found no scroller, so the pass never ran and the export held only the
    // turns on screen.
    const page = `<!DOCTYPE html><html><body>
      <div data-autoscroll-container="" id="scroller">
        <div data-testid="transcript-list" role="feed"><div id="inner"></div></div>
      </div>
    </body></html>`;
    const html = (index: number): string => {
      const n = Math.floor(index / 2);
      return index % 2 === 0
        ? `<div data-testid="transcript-row"><article><div data-testid="user-message">
             <p class="whitespace-pre-wrap">question ${n}</p></div></article></div>`
        : `<div data-testid="transcript-row"><article>
             <div data-testid="assistant-message" data-is-streaming="false">
             <div class="standard-markdown"><p>answer ${n}</p></div></div></article></div>`;
    };
    const { doc } = buildVirtualized(6, html, undefined, page);
    const parser = new ClaudeParser(doc);
    expect(parser.parse().conversation?.pairs.length).toBeLessThan(3);

    const result = await run(parser, doc);

    expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual([
      'question 0',
      'question 1',
      'question 2',
    ]);
    expect(result.conversation?.pairs.map((pair) => pair.answer.content)).toEqual([
      'answer 0',
      'answer 1',
      'answer 2',
    ]);
  });

  it('stitches project transcripts whose answers span several messages', async () => {
    vi.useFakeTimers();
    // A project transcript answers each question with two assistant messages
    // (probed live 2026-12-18), so a window often holds only the first half of
    // an answer. Without a stable pair id the half and the whole read as two
    // different exchanges and the export printed both.
    const page = `<!DOCTYPE html><html><body>
      <div data-autoscroll-container="" id="scroller"><div id="inner"></div></div>
    </body></html>`;
    const html = (index: number): string => {
      const n = Math.floor(index / 3);
      if (index % 3 === 0) {
        return `<div data-turn-key="u${n}"><div data-testid="user-message">
          <div data-prose-font=""><p>question ${n}</p></div></div></div>`;
      }
      return `<div data-testid="assistant-message" data-turn-key="a${index}" data-is-streaming="false">
        <div data-alluvium=""><p>answer ${n} part ${index % 3}</p></div></div>`;
    };
    const { doc } = buildVirtualized(9, html, 'https://claude.ai/code/project/chan_TEST', page);
    const parser = new ClaudeParser(doc);

    const result = await run(parser, doc);

    expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual([
      'question 0',
      'question 1',
      'question 2',
    ]);
    expect(result.conversation?.pairs.map((pair) => pair.answer.content)).toEqual([
      'answer 0 part 1\n\nanswer 0 part 2',
      'answer 1 part 1\n\nanswer 1 part 2',
      'answer 2 part 1\n\nanswer 2 part 2',
    ]);
  });

  it('joins a window whose answer misses a not-yet-rendered middle message', async () => {
    vi.useFakeTimers();
    // A project transcript mounts a message as an empty placeholder until it
    // is measured, so the window at rest reads parts 1 + 3 of an answer and the
    // next one up reads 1 + 2 + 3. The shorter is not a substring of the
    // longer, which is what used to stop the join (live 2026-12-18).
    const page = `<!DOCTYPE html><html><body>
      <div data-autoscroll-container="" id="scroller"><div id="inner"></div></div>
    </body></html>`;
    const row = (index: number, scrollTop: number, max: number): string => {
      const n = Math.floor(index / 4);
      const part = index % 4;
      if (part === 0) {
        return `<div data-turn-key="u${n}"><div data-testid="user-message">
          <div data-prose-font=""><p>question ${n}</p></div></div></div>`;
      }
      const placeholder = n === 2 && part === 2 && scrollTop === max;
      return `<div data-testid="assistant-message" data-turn-key="a${index}" data-is-streaming="false">
        ${placeholder ? '' : `<div data-alluvium=""><p>answer ${n} part ${part}</p></div>`}</div>`;
    };
    // Rows a tenth of the viewport and 18 of them, so the window at rest and
    // the next one up both hold exchange 2 whole (as the live list does): its
    // middle part is a placeholder in the first and rendered in the second.
    const ROW = VIEWPORT / 10;
    const total = 18;
    const max = total * ROW - VIEWPORT;
    const { doc } = buildScroller(
      {
        contentHeight: total * ROW,
        mount: (scrollTop) => {
          const first = Math.floor(scrollTop / ROW);
          const last = Math.floor((scrollTop + VIEWPORT - 1) / ROW);
          return Array.from({ length: total }, (_, index) => index)
            .filter((index) => index >= first && index <= last)
            .map((index) => row(index, scrollTop, max))
            .join('');
        },
      },
      'https://claude.ai/code/project/chan_TEST',
      page
    );

    const result = await run(new ClaudeParser(doc), doc);

    expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual([
      'question 0',
      'question 1',
      'question 2',
      'question 3',
      'question 4',
    ]);
    expect(result.conversation?.pairs[2]?.answer.content).toBe(
      'answer 2 part 1\n\nanswer 2 part 2\n\nanswer 2 part 3'
    );
  });

  /** A Grok chat of `total` messages whose answers are drawn `delay` ms after they mount. */
  function buildGrok(total: number, delay: number) {
    const row = (index: number, drawn: boolean): string => {
      const n = Math.floor(index / 2);
      if (index % 2 === 0) {
        return `<div data-plane-row=""><div id="response-q${n}"><div data-testid="user-message">
          <div data-bubble-text="">question ${n}</div></div></div></div>`;
      }
      return drawn
        ? `<div data-plane-row=""><div id="response-a${n}"><div data-testid="assistant-message">
          <div data-response-markdown=""><p>answer ${n}</p></div></div></div></div>`
        : '<div data-plane-row=""></div>';
    };
    let mounts = 0;
    const built = buildScroller(
      {
        contentHeight: total * TURN_HEIGHT,
        mount: (scrollTop) => {
          const first = Math.floor(scrollTop / TURN_HEIGHT);
          const last = Math.min(total - 1, Math.floor((scrollTop + VIEWPORT - 1) / TURN_HEIGHT));
          const html = (drawn: boolean): string => {
            let rows = '';
            for (let index = first; index <= last; index += 1) rows += row(index, drawn);
            return rows;
          };
          const mount = (mounts += 1);
          setTimeout(() => {
            if (mount === mounts) built.doc.getElementById('inner')!.innerHTML = html(true);
          }, delay);
          return html(false);
        },
      },
      'https://grok.com/c/c1',
      `<!DOCTYPE html><html><body><div data-testid="chat-transcript-scroller" id="scroller">
        <div id="inner"></div></div></body></html>`
    );
    return built;
  }

  it('waits for Grok answers that are drawn after their questions', async () => {
    vi.useFakeTimers();
    const { doc } = buildGrok(12, 900);
    const result = await run(new GrokParser(doc), doc);
    expect(result.conversation!.pairs.map((p) => [p.question.content, p.answer.content])).toEqual(
      Array.from({ length: 6 }, (_, n) => [`question ${n}`, `answer ${n}`])
    );
  });

  it.each([
    ['/c/c1', '/c/c2'],
    ['/project/p?chat=c1', '/project/p?chat=c2'],
  ])('does not export the chat opened while it waited: %s to %s', async (from, to) => {
    vi.useFakeTimers();
    const { doc } = buildGrok(12, 900);
    doc.defaultView!.history.pushState({}, '', from);
    const pending = parseAllTurns(new GrokParser(doc), doc);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    doc.defaultView!.history.pushState({}, '', to);
    await vi.advanceTimersByTimeAsync(PENDING_TURN_MS * 2);
    expect((await pending).success).toBe(false);
  });

  it('keeps the whole chat when only the message id in the address changes', async () => {
    vi.useFakeTimers();
    const { doc, scroller } = buildGrok(12, 0);
    const inner = Object.getOwnPropertyDescriptor(scroller, 'scrollTop')!;
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => inner.get!.call(scroller) as number,
      set: (next: number) => {
        inner.set!.call(scroller, next);
        doc.defaultView!.history.replaceState({}, '', `/c/c1?rid=${next}`);
      },
    });
    const result = await run(new GrokParser(doc), doc);
    expect(result.conversation!.pairs).toHaveLength(6);
  });

  it('waits only once for a Grok answer that is never drawn', async () => {
    vi.useFakeTimers();
    const { doc } = buildGrok(12, 1e9);
    let done = false;
    void parseAllTurns(new GrokParser(doc), doc).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(PENDING_TURN_MS + SETTLE_MS * 20);
    expect(done).toBe(true);
  });

  it('restores the scroll position the user was at', async () => {
    vi.useFakeTimers();
    const { doc, scroller } = buildVirtualized(6);
    scroller.scrollTop = 400;
    const parser = new ClaudeParser(doc);

    await run(parser, doc);

    expect(scroller.scrollTop).toBe(400);
  });

  it('stops when it reaches the top', async () => {
    vi.useFakeTimers();
    // Scrollable, but the same single pair whatever the scroll position: every
    // step after the first harvests nothing new.
    const { doc } = buildScroller({
      contentHeight: 10_000,
      mount: () => turnHtml(0) + turnHtml(1),
    });
    const parser = new ClaudeParser(doc);
    const parse = vi.spyOn(parser, 'parse');

    const result = await run(parser, doc);

    expect(parse.mock.calls.length).toBeLessThan(MAX_SCROLL_STEPS);
    expect(result.conversation?.pairs).toHaveLength(1);
  });

  it('falls back to the plain parse when the cap stops it short of the user', async () => {
    vi.useFakeTimers();
    // Effectively infinite content, and a fresh pair at every scroll position,
    // so the cap ends the walk long before it reaches scrollTop 0 -- where the
    // user is, and where the plain parse read the pairs in front of them.
    const { doc } = buildScroller({
      contentHeight: 1_000_000,
      mount: (scrollTop) =>
        `<div data-test-render-count="1"><div class="mb-1 mt-6 group"><div data-testid="user-message">
           <p class="whitespace-pre-wrap break-words">question ${scrollTop}</p></div></div></div>
         <div data-test-render-count="1"><div data-is-streaming="false"><div class="font-claude-response">
           <div class="standard-markdown"><p>answer ${scrollTop}</p></div></div></div></div>`,
    });
    const parser = new ClaudeParser(doc);

    const result = await run(parser, doc);

    // A walk that never reached the user's own window must not hand back a
    // conversation missing the exchanges they can see: never worse than the
    // plain parse.
    expect(result.conversation?.pairs).toHaveLength(1);
    expect(result.conversation?.pairs[0]?.question.content).toBe('question 0');
  });

  it('keeps a pair that straddles a window boundary', async () => {
    vi.useFakeTimers();
    // Eight turns: with whole-viewport steps the sampled windows never mount
    // both halves of pair 1, and it vanishes from the export. Windows have to
    // overlap for a pair sitting on a boundary to be seen whole anywhere.
    const { doc } = buildVirtualized(8);
    const parser = new ClaudeParser(doc);

    const result = await run(parser, doc);

    expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual([
      'question 0',
      'question 1',
      'question 2',
      'question 3',
    ]);
  });

  it('keeps two distinct exchanges that have identical text', async () => {
    vi.useFakeTimers();
    // "thanks" / "you're welcome", twice in one conversation. Keyed by content
    // alone the second one disappears; the windows have to be stitched by
    // sequence position instead.
    const { doc } = buildScroller({
      contentHeight: 6 * TURN_HEIGHT,
      mount: (scrollTop) => {
        const first = Math.floor(scrollTop / TURN_HEIGHT);
        const last = Math.floor((scrollTop + VIEWPORT - 1) / TURN_HEIGHT);
        return (
          Array.from({ length: 6 }, (_, index) => index)
            .filter((index) => index >= first && index <= last)
            // Turns 0-1 and 4-5 are the same exchange; 2-3 is a different one.
            .map((index) => turnHtml(index < 2 || index > 3 ? index % 2 : index))
            .join('')
        );
      },
    });
    const parser = new ClaudeParser(doc);

    const result = await run(parser, doc);

    expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual([
      'question 0',
      'question 1',
      'question 0',
    ]);
  });

  it('runs one pass at a time so concurrent exports cannot interleave', async () => {
    vi.useFakeTimers();
    // Export and print can be in flight together (lo-08b0). Two walks sharing
    // a scroller would restore each other's stale position.
    const { doc, scroller } = buildVirtualized(6);
    scroller.scrollTop = 400;
    const parser = new ClaudeParser(doc);

    const first = parseAllTurns(parser, doc);
    const second = parseAllTurns(parser, doc);
    await vi.advanceTimersByTimeAsync(SETTLE_MS * (MAX_SCROLL_STEPS + 5) * 2);
    const results = await Promise.all([first, second]);

    expect(scroller.scrollTop).toBe(400);
    for (const result of results) {
      expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual([
        'question 0',
        'question 1',
        'question 2',
      ]);
    }
  });

  it('keeps warnings raised by the windows it walked through', async () => {
    vi.useFakeTimers();
    const { doc } = buildVirtualized(6);
    const parser = new ClaudeParser(doc);
    const real = parser.parse.bind(parser);
    let call = 0;
    vi.spyOn(parser, 'parse').mockImplementation(() => {
      call += 1;
      const result = real();
      return call === 2 ? { ...result, warnings: ['a turn failed to read'] } : result;
    });

    const result = await run(parser, doc);

    expect(result.warnings).toContain('a turn failed to read');
  });

  it('stitches ChatGPT windows that cut between a question and its answer', async () => {
    vi.useFakeTimers();
    // ChatGPT keeps an assistant unit that has no question before it -- that is
    // what makes a scheduled task export at all. But at a window's LEADING edge
    // that orphan is half of an exchange the next window up produces whole, and
    // the two cannot be stitched: `pairKey` sees ("", answer) against
    // (question, answer), the join fails, and both survive. Three exchanges came
    // out as five pairs with two answers printed twice.
    const { doc } = buildVirtualized(6, chatgptUnitHtml, 'https://chatgpt.com/c/abc123');
    const parser = new ChatGPTParser(doc);

    expect(parser.parse().conversation?.pairs.length).toBeLessThan(3);

    const result = await run(parser, doc);

    expect(result.conversation?.pairs.map((pair) => pair.question.content)).toEqual([
      'question 0',
      'question 1',
      'question 2',
    ]);
    expect(result.conversation?.pairs.map((pair) => pair.answer.content)).toEqual([
      'answer 0',
      'answer 1',
      'answer 2',
    ]);
  });

  it('folds a partial grouped answer into the window that saw all of it', async () => {
    vi.useFakeTimers();
    // One turn can deliver SEVERAL assistant units, and units unmount
    // independently (4 of 6 in the DOM at rest, measured live), so a window
    // boundary can fall INSIDE one answer: one window mounts `question 1` with
    // only PART ONE, the window above it mounts both parts. `pairKey` carries
    // the whole answer text, so the two copies did not join and the export
    // printed that question twice, once truncated.
    const user = (key: string, text: string): string =>
      `<div data-content-search-unit-key="${key}"><div data-user-message-bubble="">
         <div class="whitespace-pre-wrap">${text}</div></div></div>`;
    const assistant = (key: string, text: string): string =>
      `<div data-content-search-unit-key="${key}"><div data-chatgpt-selection-message-id="${key}">
         <div data-markdown-text-style=""><p>${text}</p></div></div></div>`;
    // Five unit-height slots: question 0, answer 0, question 1, and answer 1 in
    // two units. The units of one turn share a single `[data-turn-key]`
    // wrapper, as they do live -- that wrapper is what groups them.
    const { doc } = buildScroller(
      {
        contentHeight: 5 * TURN_HEIGHT,
        mount: (scrollTop) => {
          const first = Math.floor(scrollTop / TURN_HEIGHT);
          const last = Math.floor((scrollTop + VIEWPORT - 1) / TURN_HEIGHT);
          const on = (slot: number, html: string): string =>
            slot >= first && slot <= last ? html : '';
          const wrap = (key: string, units: string): string =>
            units ? `<div data-turn-key="${key}">${units}</div>` : '';
          return (
            wrap(
              't-0',
              on(0, user('t-0:0:user', 'question 0')) +
                on(1, assistant('t-0:2:assistant', 'answer 0'))
            ) +
            wrap(
              't-1',
              on(2, user('t-1:0:user', 'question 1')) +
                on(3, assistant('t-1:1:assistant', 'PART ONE of answer 1.')) +
                on(4, assistant('t-1:2:assistant', 'PART TWO of answer 1.'))
            )
          );
        },
      },
      'https://chatgpt.com/c/abc123'
    );
    const parser = new ChatGPTParser(doc);

    const result = await run(parser, doc);
    const pairs = result.conversation?.pairs ?? [];

    expect(pairs.map((pair) => pair.question.content)).toEqual(['question 0', 'question 1']);
    expect(pairs[1]?.answer.content).toContain('PART ONE');
    expect(pairs[1]?.answer.content).toContain('PART TWO');
  });

  it('reconciles a partial grouped answer wherever the windows join', async () => {
    vi.useFakeTimers();
    // The partial copy and the complete one need not be adjacent. Scripted
    // windows, because the arrangement is the point and not the geometry:
    // `[P, (Q, A1)]` coming in against `[P, (Q, A1 + A2)]` already collected
    // failed the run match outright on a whole-answer key, so the export
    // carried P twice AND both copies of Q. The plain parse at rest is the
    // partial window here too, so the walk gains no pair and must still win.
    const partial = [pair('t-p', 'P', 'the P answer'), pair('t-q', 'Q', 'PART ONE.')];
    const complete = [pair('t-p', 'P', 'the P answer'), pair('t-q', 'Q', 'PART ONE. PART TWO.')];
    const { doc } = buildVirtualized(6);
    const parser = new ClaudeParser(doc);
    const real = parser.parse();
    // The plain parse, then the bottom window, then the windows above it.
    const windows = [partial, complete, partial, partial];
    let call = -1;
    vi.spyOn(parser, 'parse').mockImplementation(() => {
      call += 1;
      return {
        ...real,
        conversation: { ...real.conversation, pairs: windows[Math.min(call, windows.length - 1)] },
      } as typeof real;
    });

    const result = await run(parser, doc);
    const pairs = result.conversation?.pairs ?? [];

    expect(pairs.map((item) => item.question.content)).toEqual(['P', 'Q']);
    expect(pairs[1]?.answer.content).toBe('PART ONE. PART TWO.');
  });

  it('keeps two exchanges whose question repeats and whose answers nest', async () => {
    vi.useFakeTimers();
    // "Continue" -> "Done." sits above "Continue" -> "Done. Next step.": one
    // answer contains the other, so folding on content alone would read them as
    // one exchange seen twice and keep only the longer copy -- and the contract
    // would wave it through, the plain parse at rest holding only the shorter
    // one. Their turn keys differ, which is the whole of what tells them apart.
    const above = [pair('t-1', 'Continue', 'Done.')];
    const below = [pair('t-2', 'Continue', 'Done. Next step.')];
    const { doc } = buildVirtualized(6);
    const parser = new ClaudeParser(doc);
    const real = parser.parse();
    // The plain parse, then the bottom window, then the windows above it.
    const windows = [above, below, above, above];
    let call = -1;
    vi.spyOn(parser, 'parse').mockImplementation(() => {
      call += 1;
      return {
        ...real,
        conversation: { ...real.conversation, pairs: windows[Math.min(call, windows.length - 1)] },
      } as typeof real;
    });

    const result = await run(parser, doc);
    const pairs = result.conversation?.pairs ?? [];

    expect(pairs.map((item) => item.answer.content)).toEqual(['Done.', 'Done. Next step.']);
  });

  it('leaves a streaming conversation alone', async () => {
    vi.useFakeTimers();
    const { doc, scroller } = buildVirtualized(6);
    const streaming = doc.createElement('div');
    streaming.setAttribute('data-is-streaming', 'true');
    doc.body.appendChild(streaming);
    const parser = new ClaudeParser(doc);
    const parse = vi.spyOn(parser, 'parse');

    const result = await run(parser, doc);

    expect(parse).toHaveBeenCalledTimes(1);
    expect(scroller.scrollTop).toBe(0);
    expect(result.conversation?.pairs.length).toBeLessThan(3);
  });
});
