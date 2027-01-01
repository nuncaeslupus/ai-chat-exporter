/** The export run: one tab, one chat at a time, and every way it can end early. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MAX_FAILURES_IN_A_ROW, runExport } from '../../../../src/extension/bulk/run';
import type { ExportChatFileMessage } from '../../../../src/shared/bulk';

const warnings = new Map<string, string>();
vi.mock('../../../../src/shared/transfer', () => ({
  collect: (_tab: number, id: string) => Promise.resolve({ id, warning: warnings.get(id) }),
}));
const build = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/extension/build-file', () => ({ buildFile: build }));

const TAB = 7;
interface Answer {
  success: boolean;
  data?: unknown;
  error?: string;
  warning?: string;
}

function listeners<T extends unknown[]>() {
  const all = new Set<(...args: T) => void>();
  return {
    addListener: (fn: (...args: T) => void) => all.add(fn),
    removeListener: (fn: (...args: T) => void) => all.delete(fn),
    emit: (...args: T) => {
      [...all].forEach((fn) => {
        fn(...args);
      });
    },
    count: () => all.size,
  };
}

const onUpdated = listeners<[number, { status?: string }]>();
const onRemoved = listeners<[number]>();
const onMessage = listeners<[unknown, unknown]>();
let answer: (message: ExportChatFileMessage) => Answer | Promise<Answer>;
const remove = vi.fn();
const update = vi.fn();

const chats = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
  id,
  title: `Chat ${id}`,
  url: `https://chatgpt.com/c/${id}`,
}));
const file = (id: string): Answer => ({
  success: true,
  data: id,
});

beforeEach(() => {
  warnings.clear();
  build.mockImplementation(({ id, warning }: { id: string; warning?: string }) =>
    Promise.resolve({ filename: `${id}.md`, blob: new Blob(['x']), ...(warning && { warning }) })
  );
  answer = ({ chatId }) => file(chatId);
  remove.mockResolvedValue(undefined);
  update.mockImplementation(() => {
    queueMicrotask(() => {
      // A leftover "complete" of the previous page must not count.
      onUpdated.emit(TAB, { status: 'complete' });
      onUpdated.emit(TAB, { status: 'loading' });
      onUpdated.emit(TAB, { status: 'complete' });
    });
    return Promise.resolve({});
  });
  vi.stubGlobal('chrome', {
    runtime: { onMessage },
    tabs: {
      create: vi.fn().mockResolvedValue({ id: TAB }),
      sendMessage: (_tab: number, message: ExportChatFileMessage) =>
        Promise.resolve(answer(message)),
      update,
      remove,
      onUpdated,
      onRemoved,
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('runExport', () => {
  it('opens each chat in turn and returns the files in order', async () => {
    const progress = vi.fn();
    const result = await runExport(chats, 'md', progress);

    expect(update.mock.calls.map((call) => (call[1] as { url: string }).url)).toEqual(
      chats.map((chat) => chat.url)
    );
    expect(result.files.map(({ file }) => file.filename)).toEqual(
      chats.map((chat) => `${chat.id}.md`)
    );
    expect(result).toMatchObject({ failed: [], partial: [], stopped: false });
    expect(progress).toHaveBeenLastCalledWith(5, chats[4], TAB);
  });

  it('closes its tab and leaves no listener behind', async () => {
    await runExport(chats, 'md', vi.fn());
    expect(remove).toHaveBeenCalledWith(TAB);
    expect([onUpdated.count(), onRemoved.count(), onMessage.count()]).toEqual([0, 0, 0]);
  });

  it('goes on after a chat that fails, and reports degraded ones', async () => {
    warnings.set('c', 'something');
    answer = ({ chatId }) => {
      if (chatId === 'b') return { success: false, error: 'errorNoConversationParsed' };
      return file(chatId);
    };
    const result = await runExport(chats, 'md', vi.fn());

    expect(result.files).toHaveLength(4);
    expect(result.failed).toEqual([{ chat: chats[1], reason: 'errorNoConversationParsed' }]);
    expect(result.partial).toEqual([chats[2]]);
    expect(result.stopped).toBe(false);
  });

  it('opens a chat again when its messages did not load the first time', async () => {
    let tries = 0;
    answer = ({ chatId }) => {
      if (chatId === 'b' && ++tries === 1) return { success: false, error: 'errorChatNotLoaded' };
      return file(chatId);
    };
    const result = await runExport(chats, 'md', vi.fn());
    expect(result.files.map(({ chat }) => chat.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(result.failed).toEqual([]);
    expect(update).toHaveBeenCalledTimes(6);
  });

  it('keeps to the same chat while the site is busy', async () => {
    let tries = 0;
    answer = ({ chatId }) => {
      if (chatId === 'b' && ++tries <= 3) return { success: false, error: 'errorSiteBusy' };
      return file(chatId);
    };
    const result = await runExport(chats, 'md', vi.fn());
    expect(result.files.map(({ chat }) => chat.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(result.failed).toEqual([]);
  });

  it('gives a chat up when the site stays busy', async () => {
    answer = ({ chatId }) =>
      chatId === 'b' ? { success: false, error: 'errorSiteBusy' } : file(chatId);
    const result = await runExport(chats, 'md', vi.fn());
    expect(result.failed).toEqual([{ chat: chats[1], reason: 'errorSiteBusy' }]);
    expect(result.files).toHaveLength(4);
    expect(update).toHaveBeenCalledTimes(8);
  });

  it('does not repeat a chat that would fail the same way', async () => {
    answer = ({ chatId }) =>
      chatId === 'b' ? { success: false, error: 'errorChatChanged' } : file(chatId);
    await runExport(chats, 'md', vi.fn());
    expect(update).toHaveBeenCalledTimes(5);
  });

  it('gives up after several failures in a row', async () => {
    answer = () => ({ success: false, error: 'x' });
    const result = await runExport(chats, 'md', vi.fn());
    expect(result.failed).toHaveLength(MAX_FAILURES_IN_A_ROW);
    expect(result.stopped).toBe(true);
  });

  it('keeps the finished files when Stop is pressed on the chat page', async () => {
    answer = ({ chatId }) => {
      if (chatId !== 'c') return file(chatId);
      onMessage.emit({ type: 'bulk_cancel' }, { tab: { id: TAB } });
      return new Promise<Answer>(() => undefined);
    };
    const result = await runExport(chats, 'md', vi.fn());
    expect(result.files.map(({ chat }) => chat.id)).toEqual(['a', 'b']);
    expect(result).toMatchObject({ stopped: true, failed: [] });
  });

  it('ignores a Stop from another tab', async () => {
    answer = ({ chatId }) => {
      onMessage.emit({ type: 'bulk_cancel' }, { tab: { id: TAB + 1 } });
      return file(chatId);
    };
    expect((await runExport(chats, 'md', vi.fn())).stopped).toBe(false);
  });

  it('stops when the user closes the tab', async () => {
    answer = ({ chatId }) => {
      if (chatId === 'b') onRemoved.emit(TAB);
      return file(chatId);
    };
    const result = await runExport(chats, 'md', vi.fn());
    expect(result.files.map(({ chat }) => chat.id)).toEqual(['a']);
    expect(result.stopped).toBe(true);
  });
});
