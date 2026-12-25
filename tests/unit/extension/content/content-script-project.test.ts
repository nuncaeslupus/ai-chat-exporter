/**
 * On a classic Claude project page the content script exports the whole
 * project from the API instead of parsing the page. All values are invented.
 */

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { setMockUrl } from '../../../setup/vitest.setup';
import { createTestQAPair } from '../../../utils/exporter-helpers';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

const PROJECT = '01a23e24-0000-4000-8000-000000000001';
const ORG = '84011667-0000-4000-8000-000000000002';

const mockParse = vi.fn();
const mockFetchProject = vi.fn();
const mockFetchApiData = vi.fn();
const mockEnrich = vi.fn();
const mockFetchChannel = vi.fn();

vi.mock('../../../../src/core/parsers/load-detector', () => ({
  loadDetector: () =>
    Promise.resolve(() => ({ platformInfo: { id: 'claude' }, selectors: {}, parse: mockParse })),
}));

vi.mock('../../../../src/core/services/claude-api-service', () => ({
  ClaudeApiService: {
    organizationIdFor: () => Promise.resolve(ORG),
    fetchProject: (...args: unknown[]) => mockFetchProject(...args) as unknown,
    fetchChannel: (...args: unknown[]) => mockFetchChannel(...args) as unknown,
    fetchConversationData: (...args: unknown[]) => mockFetchApiData(...args) as unknown,
    // The fixture "API response" is already the pairs it stands for.
    pairsFromApi: (data: unknown) => data,
    enrichConversation: (...args: unknown[]) => mockEnrich(...args) as unknown,
  },
}));

type Listener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void
) => boolean;

let listener: Listener;

async function getConversation(): Promise<{ success: boolean; data: unknown }> {
  vi.resetModules();
  await import('../../../../src/extension/content/content-script');
  // eslint-disable-next-line @typescript-eslint/unbound-method -- vi.fn() mocks don't use `this`
  const addListener = chrome.runtime.onMessage.addListener as ReturnType<typeof vi.fn>;
  listener = addListener.mock.calls.at(-1)![0] as Listener;
  const sendResponse = vi.fn();
  listener({ type: 'get_conversation' }, {}, sendResponse);
  await vi.waitFor(() => {
    expect(sendResponse).toHaveBeenCalled();
  });
  return sendResponse.mock.calls[0]![0] as { success: boolean; data: unknown };
}

describe('content-script on a Claude project page', () => {
  afterEach(() => {
    setMockUrl('https://chat.openai.com/c/test-conversation');
  });

  it('collects every chat of the project into one sectioned conversation', async () => {
    setMockUrl(`https://claude.ai/project/${PROJECT}`);
    mockFetchProject.mockResolvedValue({
      name: 'Weekend project',
      instructions: 'Be brief.',
      chats: [
        { uuid: 'c1', name: 'Garden planning' },
        { uuid: 'c2', name: 'Soup recipes' },
      ],
      files: [],
    });
    mockFetchApiData.mockImplementation(({ conversationId }: { conversationId: string }) =>
      Promise.resolve(
        conversationId === 'c1'
          ? [createTestQAPair(0, 'Q1', 'A1'), createTestQAPair(1, 'Q2', 'A2')]
          : [createTestQAPair(0, 'Q3', 'A3')]
      )
    );

    const response = await getConversation();
    const conversation = response.data as {
      title: string;
      pairs: { section?: string; question: { content: string } }[];
    };

    expect(mockParse).not.toHaveBeenCalled();
    expect(mockFetchProject).toHaveBeenCalledWith({ organizationId: ORG, projectId: PROJECT });
    expect(conversation.title).toBe('Weekend project');
    expect(conversation.pairs.map((p) => p.section)).toEqual([
      'Project instructions',
      'Contents',
      'Garden planning',
      undefined,
      'Soup recipes',
    ]);
    expect(conversation.pairs.map((p) => p.question.content)).toEqual(['', '', 'Q1', 'Q2', 'Q3']);
  });

  /** Ask the content script loaded by `getConversation` again. */
  function ask(message: unknown = { type: 'get_conversation' }): Promise<{
    success: boolean;
    data: { title: string; pairs: { section?: string }[] };
  }> {
    return new Promise((done) => {
      listener(message, {}, done as (response: unknown) => void);
    });
  }

  function oneChatProject(): void {
    setMockUrl(`https://claude.ai/project/${PROJECT}`);
    mockFetchProject.mockClear();
    mockFetchProject.mockResolvedValue({
      name: 'Weekend project',
      instructions: 'Be brief.',
      chats: [{ uuid: 'c1', name: 'Garden planning' }],
      files: [],
    });
    mockFetchApiData.mockResolvedValue([createTestQAPair(0, 'Q1', 'A1')]);
  }

  it('follows a changed language without fetching the project again', async () => {
    oneChatProject();
    const { local } = chrome.storage;
    const original = { ...local };

    const first = (await getConversation()).data as { pairs: { section?: string }[] };
    expect(first.pairs[0]?.section).toBe('Project instructions');
    Object.assign(local, { get: () => Promise.resolve({ language_preference: 'es' }) });
    vi.stubGlobal('fetch', (url: string) => {
      const locale = /_locales\/(\w+)\//.exec(url)?.[1] ?? '';
      return Promise.resolve(
        new Response(readFileSync(resolve(process.cwd(), `_locales/${locale}/messages.json`)))
      );
    });
    const second = await ask();
    vi.unstubAllGlobals();
    Object.assign(local, original);

    expect(second.data.pairs[0]?.section).toBe('Instrucciones del proyecto');
    expect(mockFetchProject).toHaveBeenCalledTimes(1);
  });

  it('joins a load in progress, and keeps it a minute after it ends however long it took', async () => {
    oneChatProject();
    await getConversation();
    let now = Date.now() + 120_000; // the first load is out of the cache
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    mockFetchProject.mockClear();
    let finish: (pairs: unknown) => void = () => undefined;
    mockFetchApiData.mockReset();
    mockFetchApiData.mockReturnValue(new Promise((done) => (finish = done)));

    const early = ask();
    await vi.waitFor(() => {
      expect(mockFetchApiData).toHaveBeenCalled();
    });
    now += 90_000;
    const late = ask();
    finish([createTestQAPair(0, 'Q1', 'A1')]);
    expect((await early).success).toBe(true);
    expect((await late).success).toBe(true);
    now += 30_000;
    await ask();
    expect(mockFetchProject).toHaveBeenCalledTimes(1);
    now += 31_000;
    await ask();
    expect(mockFetchProject).toHaveBeenCalledTimes(2);
    clock.mockRestore();
  });

  it('tries again after a load that broke', async () => {
    oneChatProject();
    mockFetchApiData.mockRejectedValueOnce(new Error('offline'));
    expect((await getConversation()).success).toBe(false);
    expect((await ask()).success).toBe(true);
  });

  it('reads another chat of the tab while a project is still loading', async () => {
    oneChatProject();
    await getConversation();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
    let finish: (pairs: unknown) => void = () => undefined;
    mockFetchApiData.mockReset();
    mockFetchApiData.mockReturnValue(new Promise((done) => (finish = done)));
    const project = ask();
    await vi.waitFor(() => {
      expect(mockFetchApiData).toHaveBeenCalled();
    });

    setMockUrl('https://claude.ai/chat/01a23e24-0000-4000-8000-000000000009');
    mockParse.mockResolvedValue({
      success: true,
      conversation: { title: 'Ordinary chat', pairs: [createTestQAPair(0, 'Q', 'A')] },
    });
    expect((await ask()).data.title).toBe('Ordinary chat');

    finish([createTestQAPair(0, 'Q1', 'A1')]);
    await project;
    clock.mockRestore();
  });

  it('leaves out a chat that fails to load instead of failing the project', async () => {
    setMockUrl(`https://claude.ai/project/${PROJECT}`);
    mockFetchProject.mockResolvedValue({
      name: 'Weekend project',
      instructions: '',
      chats: [
        { uuid: 'c1', name: 'Garden planning' },
        { uuid: 'c2', name: 'Soup recipes' },
      ],
      files: [],
    });
    mockFetchApiData.mockImplementation(({ conversationId }: { conversationId: string }) =>
      Promise.resolve(conversationId === 'c1' ? null : [createTestQAPair(0, 'Q3', 'A3')])
    );

    const conversation = (await getConversation()).data as { pairs: { section?: string }[] };

    expect(conversation.pairs.map((p) => p.section)).toEqual(['Soup recipes']);
  });

  it('reports progress per chat and stops on request, keeping what is loaded', async () => {
    setMockUrl(`https://claude.ai/project/${PROJECT}`);
    mockFetchProject.mockResolvedValue({
      name: 'Weekend project',
      instructions: '',
      chats: [
        { uuid: 'c1', name: 'Garden planning' },
        { uuid: 'c2', name: 'Soup recipes' },
        { uuid: 'c3', name: 'Bike repair' },
      ],
      files: [],
    });
    mockFetchApiData.mockImplementation(({ conversationId }: { conversationId: string }) => {
      // The popup's Stop arrives while the second chat is loading.
      if (conversationId === 'c2') listener({ type: 'cancel_project_load' }, {}, vi.fn());
      return Promise.resolve([createTestQAPair(0, `Q ${conversationId}`, 'A')]);
    });
    const sendMessage = chrome.runtime.sendMessage as ReturnType<typeof vi.fn>;
    sendMessage.mockClear();

    const conversation = (await getConversation()).data as { pairs: { section?: string }[] };

    expect(conversation.pairs.map((p) => p.section)).toEqual([
      'Contents',
      'Garden planning',
      'Soup recipes',
    ]);
    expect(mockFetchApiData).not.toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'c3' })
    );
    expect(sendMessage.mock.calls.map(([m]) => m as unknown)).toEqual([
      { type: 'project_progress', done: 0, total: 3 },
      { type: 'project_progress', done: 1, total: 3 },
    ]);
  });

  it('stops before the first chat when Stop comes that early, and starts over next time', async () => {
    oneChatProject();
    const project: unknown = await mockFetchProject();
    mockFetchApiData.mockClear();
    mockFetchProject.mockImplementationOnce(() => {
      listener({ type: 'cancel_project_load' }, {}, vi.fn());
      return Promise.resolve(project);
    });

    expect((await getConversation()).data).toBeNull();
    expect(mockFetchApiData).not.toHaveBeenCalled();
    expect((await ask()).data.pairs.map((p) => p.section)).toContain('Garden planning');
  });

  it('forgets a Stop pressed while nothing is loading', async () => {
    oneChatProject();
    await getConversation();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
    await ask({ type: 'cancel_project_load' });
    mockFetchApiData.mockClear();
    expect((await ask()).data.pairs.map((p) => p.section)).toContain('Garden planning');
    expect(mockFetchApiData).toHaveBeenCalledTimes(1);
    clock.mockRestore();
  });

  it('exports a new-style project: main chat, then every thread', async () => {
    setMockUrl('https://claude.ai/code/project/chan_TEST?overviewTab=library');
    const m = (id: string, minute: number, human: boolean, body: string) => ({
      id,
      createdAt: `2026-12-18T10:0${String(minute)}:00Z`,
      human,
      notice: false,
      body,
      files: [],
    });
    mockFetchChannel.mockImplementation(
      (r: { name?: boolean; roots?: boolean; threadId?: string; cursor?: string }) => {
        if (r.name) return Promise.resolve({ name: 'Garden' });
        if (r.roots) return Promise.resolve({ messages: [m('root', 0, true, 'Seed order')] });
        if (r.threadId) {
          return Promise.resolve({
            messages: [m('root', 0, true, 'Seed order'), m('t1', 1, false, 'Tulips.')],
          });
        }
        // The main timeline comes in two pages.
        return Promise.resolve(
          r.cursor
            ? { messages: [m('h1', 2, true, 'Q main')] }
            : { messages: [m('c1', 3, false, 'A main')], nextCursor: 'p2' }
        );
      }
    );
    const sendMessage = chrome.runtime.sendMessage as ReturnType<typeof vi.fn>;
    sendMessage.mockClear();

    const conversation = (await getConversation()).data as {
      title: string;
      pairs: { section?: string; question: { content: string }; answer: { content: string } }[];
    };

    expect(mockParse).not.toHaveBeenCalled();
    expect(conversation.title).toBe('Garden');
    expect(
      conversation.pairs.map((p) => [p.section, p.question.content, p.answer.content])
    ).toEqual([
      ['Contents', '', '1. Main chat\n2. Seed order'],
      ['Main chat', 'Q main', 'A main'],
      ['Seed order', 'Seed order', 'Tulips.'],
    ]);
    expect(sendMessage).toHaveBeenCalledWith({ type: 'project_progress', done: 0, total: 1 });
  });

  it('stops between the threads of a new-style project', async () => {
    setMockUrl('https://claude.ai/code/project/chan_TEST');
    const m = (id: string, minute: number, body: string) => ({
      id,
      createdAt: `2026-12-18T10:0${String(minute)}:00Z`,
      human: true,
      notice: false,
      body,
      files: [],
    });
    const roots = [m('r1', 0, 'Seed order'), m('r2', 1, 'Watering')];
    mockFetchChannel.mockClear();
    mockFetchChannel.mockImplementation(
      (r: { name?: boolean; roots?: boolean; threadId?: string }) => {
        if (r.name) return Promise.resolve({ name: 'Garden' });
        // The popup's Stop arrives while the first thread is loading.
        if (r.threadId) listener({ type: 'cancel_project_load' }, {}, vi.fn());
        return Promise.resolve({ messages: r.threadId ? [roots[0]] : roots });
      }
    );

    expect((await getConversation()).success).toBe(true);
    expect(mockFetchChannel).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'r1' }));
    expect(mockFetchChannel).not.toHaveBeenCalledWith(expect.objectContaining({ threadId: 'r2' }));
  });
});
