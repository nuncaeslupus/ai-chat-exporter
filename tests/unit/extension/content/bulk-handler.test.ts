/** What the chat page answers to the several-chats page. All chats are invented. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BUSY_PAUSE_MS,
  answerBulkMessage,
  type ReadPipeline,
} from '../../../../src/extension/content/bulk-handler';
import { LIST_WAIT_MS } from '../../../../src/extension/content/chat-list';
import { READY_TIMEOUT_MS } from '../../../../src/extension/content/chat-ready';
import type { IParser } from '../../../../src/core/types';
import { setMockUrl } from '../../../setup/vitest.setup';
import { createTestConversation, createTestQAPair } from '../../../utils/exporter-helpers';
import { connectTransfer } from '../../../utils/transfer';
import { collect } from '../../../../src/shared/transfer';
import type { ReadChat } from '../../../../src/extension/build-file';

const panel = (): ShadowRoot | null | undefined =>
  document.getElementById('ai-chat-exporter-bulk-panel')?.shadowRoot;

let hidden = false;
function setHidden(value: boolean): void {
  hidden = value;
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  document.body.innerHTML = '';
  document.getElementById('ai-chat-exporter-bulk-panel')?.remove();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setMockUrl('https://chat.openai.com/c/test-conversation');
});

/** A sidebar that adds `pageSize` chats each time it is scrolled to its end. */
function sidebar(
  total: number,
  pageSize: number,
  link: (i: number) => string,
  loadMs = 300
): HTMLElement {
  document.body.innerHTML =
    '<nav><infinite-scroller id="s" style="overflow-y:auto"></infinite-scroller></nav>';
  const scroller = document.getElementById('s')!;
  let count = 0;
  let top = 0;
  const add = (): void => {
    for (let i = 0; i < pageSize && count < total; i += 1, count += 1) {
      scroller.insertAdjacentHTML('beforeend', link(count));
    }
  };
  add();
  Object.defineProperties(scroller, {
    clientHeight: { value: 100 },
    scrollHeight: { get: () => count * 30 },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        const max = Math.max(0, count * 30 - 100);
        const next = Math.min(value, max);
        if (next !== top && next === max && !hidden) setTimeout(add, loadMs);
        top = next;
      },
    },
  });
  return scroller;
}

const never: ReadPipeline = () => Promise.reject(new Error('not expected'));

async function list(): Promise<{ id: string; title: string; url: string }[]> {
  const answer = answerBulkMessage({ type: 'list_chats' }, () => null, never);
  await vi.runAllTimersAsync();
  return (await answer).data as { id: string; title: string; url: string }[];
}

describe('list_chats', () => {
  it('waits for a slow Gemini page instead of ending the list there', async () => {
    setMockUrl('https://gemini.google.com/app');
    sidebar(
      12,
      5,
      (i) =>
        `<a href="https://gemini.google.com/app/id${i}"><span class="title-text">${i}</span></a>`,
      9000
    );
    expect(await list()).toHaveLength(12);
  });

  it('scrolls the Gemini sidebar until every chat is in, and puts it back', async () => {
    setMockUrl('https://gemini.google.com/app');
    const scroller = sidebar(
      23,
      5,
      (i) =>
        `<a href="https://gemini.google.com/app/id${i}?x=1"><span class="title-text"> Chat\n ${i} </span><b>new</b></a>`
    );
    const chats = await list();
    expect(chats).toHaveLength(23);
    expect(chats[22]).toEqual({
      id: 'id22',
      title: 'Chat 22',
      url: 'https://gemini.google.com/app/id22',
    });
    expect(scroller.scrollTop).toBe(0);
    expect(panel()).toBeUndefined();
  });

  it('shortens a title that is a whole message', async () => {
    setMockUrl('https://gemini.google.com/app');
    sidebar(
      1,
      1,
      () => `<a href="https://gemini.google.com/app/id0">${'Plan 🍕 '.repeat(500)}</a>`
    );
    const title = (await list())[0]!.title;
    expect([...title].length).toBeLessThanOrEqual(120);
    expect(title).toMatch(/^Plan 🍕 .*…$/u);
  });

  it('reads ChatGPT chats once each, project chats included', async () => {
    setMockUrl('https://chatgpt.com/');
    sidebar(
      6,
      6,
      (i) =>
        `<a href="https://chatgpt.com/${i % 2 ? 'g/g-p-1/' : ''}c/id${i % 4}"><span data-thread-title>Chat ${i % 4}</span></a>`
    );
    expect((await list()).map((chat) => chat.id)).toEqual(['id0', 'id1', 'id2', 'id3']);
  });

  it('waits for a ChatGPT page that takes 15 seconds', async () => {
    setMockUrl('https://chatgpt.com/');
    sidebar(9, 5, (i) => `<a href="https://chatgpt.com/c/id${i}">Chat ${i}</a>`, 15_000);
    expect(await list()).toHaveLength(9);
  });

  it('reads DeepSeek chats by title, without the menu button', async () => {
    setMockUrl('https://chat.deepseek.com/');
    sidebar(
      3,
      3,
      (i) =>
        `<a href="https://chat.deepseek.com/a/chat/s/id-${i}"><div class="ds-focus-ring"></div><div>Chat ${i}</div><div><div role="button"></div></div></a>`
    );
    expect(await list()).toEqual(
      [0, 1, 2].map((i) => ({
        id: `id-${i}`,
        title: `Chat ${i}`,
        url: `https://chat.deepseek.com/a/chat/s/id-${i}`,
      }))
    );
  });

  it('returns what it has when the user stops it', async () => {
    setMockUrl('https://gemini.google.com/app');
    sidebar(500, 5, (i) => `<a href="https://gemini.google.com/app/id${i}">Chat ${i}</a>`);
    const answer = answerBulkMessage({ type: 'list_chats' }, () => null, never);
    await vi.advanceTimersByTimeAsync(1000);
    panel()!.querySelector('button')!.click();
    await vi.runAllTimersAsync();
    const found = (await answer).data as unknown[];
    expect(found.length).toBeGreaterThan(5);
    expect(found.length).toBeLessThan(100);
  });

  it('does not take a hidden tab for the end of the list', async () => {
    setMockUrl('https://gemini.google.com/app');
    sidebar(23, 5, (i) => `<a href="https://gemini.google.com/app/id${i}">Chat ${i}</a>`);
    const answer = answerBulkMessage({ type: 'list_chats' }, () => null, never);
    await vi.advanceTimersByTimeAsync(100);
    setHidden(true);
    await vi.advanceTimersByTimeAsync(10 * LIST_WAIT_MS);
    setHidden(false);
    await vi.runAllTimersAsync();
    expect((await answer).data).toHaveLength(23);
  });

  it('answers with no chats when there is no list to read', async () => {
    setMockUrl('https://chatgpt.com/');
    const started = Date.now();
    expect(await list()).toEqual([]);
    expect(Date.now() - started).toBeLessThanOrEqual(3 * LIST_WAIT_MS);
  });
});

describe('list_chats on Claude', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const uuid = (i: number): string => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const send = vi.fn();
  const original = chrome.runtime.sendMessage;

  /** An account with `total` chats whose API answers `pageSize` at a time. */
  function account(total: number, pageSize: number, failAt = Infinity): void {
    send.mockImplementation((message: { type: string; data: { offset: number } }) => {
      if (message.type !== 'fetch_claude_chats') return Promise.resolve({ success: true });
      const { offset } = message.data;
      if (offset >= failAt) return Promise.resolve({ success: false, error: 'API 500' });
      const count = Math.max(0, Math.min(pageSize, total - offset));
      const data = Array.from({ length: count }, (_, i) => ({
        uuid: uuid(offset + i),
        name: `Chat\n ${offset + i} `,
      }));
      return Promise.resolve({ success: true, data });
    });
  }

  beforeEach(() => {
    setMockUrl('https://claude.ai/new');
    document.cookie = `lastActiveOrg=${ORG}`;
    send.mockReset();
    chrome.runtime.sendMessage = send;
  });

  afterEach(() => {
    chrome.runtime.sendMessage = original;
  });

  it('reads every page, also when the API gives fewer than asked for', async () => {
    account(45, 20);
    const chats = await list();
    expect(chats).toHaveLength(45);
    expect(chats[44]).toEqual({
      id: uuid(44),
      title: 'Chat 44',
      url: `https://claude.ai/chat/${uuid(44)}`,
    });
    expect(send).toHaveBeenCalledWith({
      type: 'fetch_claude_chats',
      data: { organizationId: ORG, offset: 15 },
    });
    expect(panel()).toBeUndefined();
  });

  const chat = (i: number): object => ({ uuid: uuid(i), name: `Chat ${i}` });

  it('names an untitled chat by its id', async () => {
    send.mockResolvedValue({ success: true, data: [{ uuid: uuid(1), name: '' }] });
    expect(await list()).toEqual([
      { id: uuid(1), title: uuid(1), url: `https://claude.ai/chat/${uuid(1)}` },
    ]);
  });

  it('fails when the API ignores the offset and keeps sending the first page', async () => {
    send.mockResolvedValue({ success: true, data: Array.from({ length: 50 }, (_, i) => chat(i)) });
    await expect(answerBulkMessage({ type: 'list_chats' }, () => null, never)).rejects.toThrow();
  });

  it('takes a list that comes whole, ignoring limit and offset', async () => {
    send.mockResolvedValue({ success: true, data: Array.from({ length: 120 }, (_, i) => chat(i)) });
    expect(await list()).toHaveLength(120);
  });

  it.each([1, 5, 6, 49, 50, 51, 95, 120])('reads all of %i chats', async (total) => {
    account(total, 50);
    expect(await list()).toHaveLength(total);
  });

  it('misses no chat when another is deleted between two pages', async () => {
    const all = Array.from({ length: 120 }, (_, i) => chat(i));
    send.mockImplementation(({ data }: { data: { offset: number } }) => {
      const page = all.slice(data.offset, data.offset + 50);
      if (data.offset === 0) all.splice(3, 1);
      return Promise.resolve({ success: true, data: page });
    });
    expect(await list()).toHaveLength(120);
  });

  it('fails instead of returning a list cut short', async () => {
    account(45, 20, 15);
    await expect(answerBulkMessage({ type: 'list_chats' }, () => null, never)).rejects.toThrow();
    expect(panel()).toBeUndefined();
  });

  it('returns what it has when the user stops it', async () => {
    account(500, 20);
    const answerPage = send.getMockImplementation()!;
    send.mockImplementation((message: { data: { offset: number } }) => {
      if (message.data.offset === 30) panel()!.querySelector('button')!.click();
      return answerPage(message) as unknown;
    });
    expect(await list()).toHaveLength(50);
  });
});

describe('export_chat_file', () => {
  const message = {
    type: 'export_chat_file',
    chatId: 'abc',
    title: 'Trip to Japan',
    format: 'md',
    position: 2,
    total: 5,
  };
  let pairs = [createTestQAPair(0, 'Where?', 'Kyoto')];
  const detect = (): IParser =>
    ({ parse: () => ({ success: true, conversation: { pairs } }) }) as unknown as IParser;
  const pipeline = vi.fn<ReadPipeline>();
  // Once: the module under test starts listening a single time.
  connectTransfer();
  const read: ReadChat = {
    conversation: createTestConversation(pairs),
    pairs,
    warning: 'warningParserContentUnreadable',
  };

  beforeEach(() => {
    setMockUrl('https://chatgpt.com/c/abc');
    pairs = [createTestQAPair(0, 'Where?', 'Kyoto')];
    pipeline.mockResolvedValue(read);
  });

  it('offers what it read, with the warning, for the page to collect', async () => {
    const answer = answerBulkMessage(message, detect, pipeline);
    // Not all timers: one of them drops an offer nobody collects.
    await vi.advanceTimersByTimeAsync(10_000);
    const { success, data } = await answer;
    expect(success).toBe(true);
    expect(await collect(1, data as string)).toEqual(read);
    expect(pipeline).toHaveBeenCalledWith('md', 'Trip to Japan');
  });

  it('waits until the messages stop changing', async () => {
    const answer = answerBulkMessage(message, detect, pipeline);
    for (let i = 0; i < 8; i += 1) {
      pairs = [createTestQAPair(0, 'Where?', 'Kyoto'.repeat(i + 1))];
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(pipeline).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect((await answer).success).toBe(true);
  });

  it('never exports another chat than the one asked for', async () => {
    setMockUrl('https://chatgpt.com/');
    const answer = answerBulkMessage(message, detect, pipeline);
    const failure = expect(answer).rejects.toThrow('errorChatNotLoaded');
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS + 1000);
    await failure;
    expect(pipeline).not.toHaveBeenCalled();
  });

  it.each([
    ['stays on it', 'https://chatgpt.com/c/other'],
    ['comes back', 'https://chatgpt.com/c/abc'],
  ])('fails when the user opens another chat during the read and %s', async (_, endsOn) => {
    const file = await pipeline('md', '');
    pipeline.mockImplementationOnce(async () => {
      setMockUrl('https://chatgpt.com/c/other');
      await new Promise((resolve) => setTimeout(resolve, 1000));
      setMockUrl(endsOn);
      return file;
    });
    const failure = expect(answerBulkMessage(message, detect, pipeline)).rejects.toThrow(
      'errorChatChanged'
    );
    await vi.runAllTimersAsync();
    await failure;
  });

  describe('when the messages never come', () => {
    let refused: { name: string; responseStatus: number; startTime: number }[] = [];

    beforeEach(() => {
      pairs = [];
      refused = [];
      vi.stubGlobal(
        'PerformanceObserver',
        class {
          observe = vi.fn();
          disconnect = vi.fn();
          takeRecords = (): typeof refused => refused;
        }
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    async function expectPause(): Promise<void> {
      const failure = expect(answerBulkMessage(message, detect, pipeline)).rejects.toThrow(
        'errorSiteBusy'
      );
      let settled = false;
      void failure.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS + BUSY_PAUSE_MS / 2);
      expect(settled).toBe(false);
      expect(panel()?.querySelector('.main')?.textContent).toMatch(/3\d|bulkPausing/);
      await vi.advanceTimersByTimeAsync(BUSY_PAUSE_MS / 2 + 1000);
      await failure;
    }

    it('counts down a minute when the site refused a request', async () => {
      refused = [{ name: 'https://chatgpt.com/backend-api/x', responseStatus: 429, startTime: 5 }];
      await expectPause();
    });

    it('counts down a minute when the chat is still opening', async () => {
      document.body.innerHTML = '<div role="status" data-thread-opening-pending=""></div>';
      await expectPause();
    });

    it.each([
      ['during the read', 1, 'warningParserContentUnreadable'],
      ['before it', -1, undefined],
    ])('warns only about a request refused %s', async (_, offset, warning) => {
      pairs = [createTestQAPair(0, 'Where?', 'Kyoto')];
      pipeline.mockImplementationOnce(() => {
        const startTime = performance.now() + offset;
        refused = [{ name: 'https://chatgpt.com/backend-api/x', responseStatus: 429, startTime }];
        return Promise.resolve({ conversation: read.conversation, pairs });
      });
      const answer = answerBulkMessage(message, detect, pipeline);
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await collect<ReadChat>(1, (await answer).data as string)).warning).toBe(warning);
    });

    it('keeps the warning when the chat is read again after the tab was hidden', async () => {
      pairs = [createTestQAPair(0, 'Where?', 'Kyoto')];
      const clean: ReadChat = { conversation: read.conversation, pairs };
      pipeline.mockResolvedValue(clean);
      pipeline.mockImplementationOnce(async () => {
        const startTime = performance.now() + 1;
        refused = [{ name: 'https://chatgpt.com/backend-api/x', responseStatus: 429, startTime }];
        setHidden(true);
        await new Promise((resolve) => setTimeout(resolve, 500));
        setHidden(false);
        return clean;
      });
      pipeline.mockClear();
      const answer = answerBulkMessage(message, detect, pipeline);
      await vi.advanceTimersByTimeAsync(10_000);
      const chat = await collect<ReadChat>(1, (await answer).data as string);
      expect(pipeline).toHaveBeenCalledTimes(2);
      expect(chat.warning).toBe('warningParserContentUnreadable');
    });

    it('fails at once when only another site refused, or a request failed otherwise', async () => {
      refused = [
        { name: 'https://chatgpt.com.example.com/x', responseStatus: 429, startTime: 5 },
        { name: 'https://chatgpt.com/backend-api/x', responseStatus: 404, startTime: 5 },
      ];
      const failure = expect(answerBulkMessage(message, detect, pipeline)).rejects.toThrow(
        'errorChatNotLoaded'
      );
      await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS + 1000);
      await failure;
    });
  });

  it('fails when the user opens another chat while it is paused', async () => {
    const file = await pipeline('md', '');
    pipeline.mockClear();
    pipeline.mockImplementationOnce(() => {
      setHidden(true);
      return Promise.resolve(file);
    });
    const failure = expect(answerBulkMessage(message, detect, pipeline)).rejects.toThrow(
      'errorChatChanged'
    );
    await vi.advanceTimersByTimeAsync(10_000);
    setMockUrl('https://chatgpt.com/c/other');
    setHidden(false);
    await vi.runAllTimersAsync();
    await failure;
    expect(pipeline).toHaveBeenCalledTimes(1);
  });

  it('pauses in a hidden tab, and reads again what was read while hidden', async () => {
    hidden = true;
    const answer = answerBulkMessage(message, detect, pipeline);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pipeline).not.toHaveBeenCalled();

    const file = await pipeline('md', '');
    pipeline.mockClear();
    pipeline.mockImplementationOnce(() => {
      setHidden(true);
      return Promise.resolve(file);
    });
    setHidden(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pipeline).toHaveBeenCalledTimes(1);
    setHidden(false);
    await vi.runAllTimersAsync();
    expect((await answer).success).toBe(true);
    expect(pipeline).toHaveBeenCalledTimes(2);
  });

  it('waits for a Deep Research frame to hand over its report', async () => {
    document.body.innerHTML = '<iframe title="internal://deep-research"></iframe>';
    const answer = answerBulkMessage(message, detect, pipeline);
    await vi.advanceTimersByTimeAsync(4000);
    expect(pipeline).not.toHaveBeenCalled();
    document.querySelector('iframe')!.setAttribute('data-ai-chat-exporter-report-text', 'Report');
    await vi.runAllTimersAsync();
    expect((await answer).success).toBe(true);
  });

  it('tells the several-chats page when Stop is pressed', async () => {
    const answer = answerBulkMessage(message, detect, pipeline);
    panel()!.querySelector('button')!.click();
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'bulk_cancel' });
    await vi.runAllTimersAsync();
    await answer;
  });
});

it('refuses anything else', async () => {
  expect((await answerBulkMessage({ type: 'other' }, () => null, never)).success).toBe(false);
});
