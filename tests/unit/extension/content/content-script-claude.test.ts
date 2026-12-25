/**
 * A Claude chat is read from Claude's API; the page is the fallback. All
 * values are invented.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setMockUrl } from '../../../setup/vitest.setup';
import { createTestConversation, createTestQAPair } from '../../../utils/exporter-helpers';
import { useLocaleMessages } from '../../../utils/locale-messages';
import { WARNING_KEYS } from '../../../../src/shared/constants';
import type { Conversation, QAPair } from '../../../../src/core/types';

useLocaleMessages();

const CHAT = 'https://claude.ai/chat/01a23e24-0000-4000-8000-000000000001';
const parse = vi.fn();
const exportFile = vi.fn();
const extractIds = vi.fn();
const fetchChat = vi.fn();

vi.mock('../../../../src/core/parsers/load-detector', () => ({
  loadDetector: () =>
    Promise.resolve(() => ({
      platformInfo: { id: 'claude' },
      selectors: {},
      getTitle: () => 'Page title',
      getModel: () => null,
      parse,
    })),
}));

vi.mock('../../../../src/core/services/claude-api-service', async (original) => {
  const { ClaudeApiService } =
    await original<typeof import('../../../../src/core/services/claude-api-service')>();
  Object.assign(ClaudeApiService, {
    extractIdsFromPage: (...args: unknown[]) => extractIds(...args) as unknown,
    fetchConversationData: (...args: unknown[]) => fetchChat(...args) as unknown,
  });
  return { ClaudeApiService };
});

vi.mock('../../../../src/core/exporters', () => ({
  getExporter: () => ({ extension: 'md', mimeType: 'text/markdown', export: exportFile }),
}));

/** Claude's answer for a chat of `count` questions. */
const chat = (count: number) => ({
  uuid: 'conv-1',
  name: 'Garden',
  model: 'claude-test-1',
  chat_messages: Array.from({ length: count }, (_, i) => String(i + 1)).flatMap((n) =>
    ['human', 'assistant'].map((sender) => ({
      uuid: `${sender}-${n}`,
      sender,
      text: '',
      content: [{ type: 'text', text: `${sender} ${n}` }],
    }))
  ),
});

describe('content-script on a Claude chat', () => {
  let ask: (message: object) => Promise<{ data?: Conversation; warning?: string; error?: string }>;
  beforeEach(async () => {
    vi.clearAllMocks();
    setMockUrl(CHAT);
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    extractIds.mockResolvedValue({ organizationId: 'org-1', conversationId: 'conv-1' });
    exportFile.mockResolvedValue({ success: true, blob: new Blob(['x']) });
    // The page holds only the last question of a chat, worded its own way.
    parse.mockReturnValue({
      success: true,
      conversation: {
        ...createTestConversation([
          createTestQAPair(0, 'page 2', 'A'),
          createTestQAPair(1, 'page 3', 'A'),
        ]),
        platform: 'claude',
        url: CHAT,
      },
    });
    vi.resetModules();
    await import('../../../../src/extension/content/content-script');
    // eslint-disable-next-line @typescript-eslint/unbound-method -- vi.fn() mocks don't use `this`
    const addListener = chrome.runtime.onMessage.addListener as ReturnType<typeof vi.fn>;
    const listener = addListener.mock.calls.at(-1)![0] as (
      message: object,
      sender: object,
      reply: (answer: never) => void
    ) => void;
    ask = (message) =>
      new Promise((done) => {
        listener(message, {}, done);
      });
  });

  const list = async (): Promise<QAPair[]> =>
    (await ask({ type: 'get_conversation' })).data?.pairs ?? [];
  const save = (picks: object = {}) => ask({ type: 'export_conversation', format: 'md', ...picks });
  const pick = (pairs: QAPair[], allPairsSelected: boolean) => ({
    selectedPairIds: pairs.map((pair) => pair.id),
    allPairsSelected,
  });
  const exported = (): string[] =>
    (exportFile.mock.calls.at(-1)![1] as QAPair[]).map((pair) => pair.question.content);

  it('lists and exports the whole chat without reading the page', async () => {
    fetchChat.mockResolvedValue(chat(3));
    const pairs = await list();
    expect(pairs.map((pair) => pair.question.content)).toEqual(['human 1', 'human 2', 'human 3']);

    const answer = await save(pick([pairs[1]!], false));
    expect(answer.warning).toBeUndefined();
    expect(exported()).toEqual(['human 2']);
    const conversation = exportFile.mock.calls[0]![0] as Conversation;
    expect(conversation).toMatchObject({ title: 'Garden', model: 'claude-test-1', url: CHAT });
    expect(parse).not.toHaveBeenCalled();
  });

  it.each([
    ['the chat ids are missing', () => extractIds.mockResolvedValue(null), 'IDS_MISSING'],
    ['Claude does not answer', () => fetchChat.mockResolvedValue(null), 'FETCH_FAILED'],
    ['the request throws', () => fetchChat.mockRejectedValue(new Error('down')), 'FETCH_FAILED'],
    ['no question came', () => fetchChat.mockResolvedValue(chat(0)), 'FETCH_FAILED'],
  ] as const)('reads the page, and says so, when %s', async (_, arrange, key) => {
    arrange();
    expect((await save()).warning).toBe(WARNING_KEYS[key]);
    expect(exported()).toEqual(['page 2', 'page 3']);
  });

  it('exports the picked questions from the listed data when Claude stops answering', async () => {
    fetchChat.mockResolvedValueOnce(chat(3)).mockResolvedValue(null);
    const pairs = await list();
    expect((await save(pick([pairs[0]!], false))).warning).toBeUndefined();
    expect(exported()).toEqual(['human 1']);
  });

  it('exports only what was ticked when the list came from the page', async () => {
    fetchChat.mockResolvedValueOnce(null).mockResolvedValue(chat(3));
    const pairs = await list();
    expect((await save(pick([pairs[1]!], false))).warning).toBe(WARNING_KEYS.IDS_MISSING);
    expect(exported()).toEqual(['page 3']);
  });

  it('exports the whole chat, and says so, when all of a page list was ticked', async () => {
    fetchChat.mockResolvedValueOnce(null).mockResolvedValue(chat(3));
    const pairs = await list();
    expect((await save(pick(pairs, true))).warning).toBe(WARNING_KEYS.LIST_INCOMPLETE);
    expect(exported()).toEqual(['human 1', 'human 2', 'human 3']);
  });

  it("reads the page when Claude's answer cannot be read", async () => {
    const odd = chat(1);
    Object.assign(odd.chat_messages[1]!, { content: [null] });
    fetchChat.mockResolvedValue(odd);
    const answer = await ask({ type: 'get_conversation' });
    expect(answer.data?.pairs.map((pair) => pair.question.content)).toEqual(['page 2', 'page 3']);
    expect((await save()).warning).toBe(WARNING_KEYS.FETCH_FAILED);
  });

  it('reads a project transcript from the page, with no warning', async () => {
    setMockUrl('https://claude.ai/code/session_1');
    expect((await save()).warning).toBeUndefined();
    expect(extractIds).not.toHaveBeenCalled();
    expect(exported()).toEqual(['page 2', 'page 3']);
  });
});
