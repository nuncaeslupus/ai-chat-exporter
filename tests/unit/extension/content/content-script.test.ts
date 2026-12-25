/**
 * Content Script - export failure reporting tests
 *
 * Regression coverage for lo-2086: a failed export (or a conversation with
 * zero parsed pairs) must be reported to the popup as `success: false`,
 * not silently swallowed and reported as success.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTestQAPair, createTestConversation } from '../../../utils/exporter-helpers';
import {
  CHATGPT_SELECTORS,
  EMBEDDED_FRAME_REPORT_ATTR,
} from '../../../../src/core/parsers/chatgpt/selectors';
import { WARNING_KEYS, ERROR_KEYS, STORAGE_KEYS } from '../../../../src/shared/constants';
import { SelectionService } from '../../../../src/core/services/selection-service';
import type { Conversation } from '../../../../src/core/types';
import type { PrintJob } from '../../../../src/extension/print/print';
import { connectTransfer } from '../../../utils/transfer';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const mockParse = vi.fn();
const mockExport = vi.fn();

vi.mock('../../../../src/core/parsers/load-detector', () => ({
  loadDetector: () =>
    Promise.resolve(() => ({
      platformInfo: { id: 'chatgpt', name: 'ChatGPT' },
      // A real parser always carries its selector set, and the scroll-to-load
      // pass reads it (`custom.scrollContainer`) before parsing.
      selectors: CHATGPT_SELECTORS,
      parse: mockParse,
    })),
}));

vi.mock('../../../../src/core/exporters', () => ({
  getExporter: () => ({
    extension: 'md',
    mimeType: 'text/markdown',
    export: mockExport,
  }),
}));

/** Grab the message listener content-script.ts registers on import. */
async function loadMessageListener() {
  vi.resetModules();
  await import('../../../../src/extension/content/content-script');
  // eslint-disable-next-line @typescript-eslint/unbound-method -- vi.fn() mocks don't use `this`
  const addListener = chrome.runtime.onMessage.addListener as ReturnType<typeof vi.fn>;
  const calls = addListener.mock.calls;
  const lastCall = calls[calls.length - 1];
  if (!lastCall) {
    throw new Error('chrome.runtime.onMessage.addListener was not called');
  }
  return lastCall[0] as (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void
  ) => boolean;
}

describe('content-script export failure reporting', () => {
  beforeEach(() => {
    mockParse.mockReset();
    mockExport.mockReset();
  });

  it('reports success:false when the exporter throws', async () => {
    const pairs = [createTestQAPair(0, 'Q', 'A')];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });
    mockExport.mockRejectedValue(new Error('boom'));

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    expect(sendResponse).toHaveBeenCalledWith({ success: false, error: 'boom' });
  });

  it('reports a parse failure when the conversation has zero pairs', async () => {
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation([]) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    // `error` is a locale key (not English prose) so the popup can resolve
    // it with getMessage() instead of leaking untranslated text.
    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: ERROR_KEYS.NOTHING_TO_EXPORT,
    });
    expect(mockExport).not.toHaveBeenCalled();
  });

  // TYPE-1 (high): the detector returning null (DOM drift, or every parser's
  // canParse() false) used to fall into the exact same `undefined` return as
  // "completed with nothing to warn about", so the listener replied
  // `{success: true}` for a page nothing was ever read from.
  it('reports failure, not success, when the page cannot be parsed at all', async () => {
    mockParse.mockReturnValue({ success: false, error: 'no container' });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: ERROR_KEYS.NO_CONVERSATION,
    });
    expect(mockExport).not.toHaveBeenCalled();
  });

  // I18N-1: the exporter can return `{success: false}` with no `error` set
  // (rather than throwing) -- the fallback text used to be a raw English
  // literal instead of a locale key, so it reached the popup untranslated.
  it('falls back to a locale key, not an English literal, when the exporter reports failure without an error message', async () => {
    const pairs = [createTestQAPair(0, 'Q', 'A')];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });
    mockExport.mockResolvedValue({ success: false });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    expect(sendResponse).toHaveBeenCalledWith({ success: false, error: 'statusExportFailed' });
  });
});

describe('content-script degraded-export reporting (lo-872a)', () => {
  beforeEach(() => {
    mockParse.mockReset();
    mockExport.mockReset();
    // jsdom has no object-URL support; these tests reach the download path.
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
  });

  it('propagates a warning the exporter itself returns (EXP-2: PDF unsupported-script)', async () => {
    // Platform isn't 'claude', so no enrichment runs — this warning can only
    // have come from the exporter's own ExportResult.warning.
    const pairs = [createTestQAPair(0, 'Q', 'A')];
    const conversation = createTestConversation(pairs);
    mockParse.mockReturnValue({ success: true, conversation });
    mockExport.mockResolvedValue({
      success: true,
      blob: new Blob(['%PDF-mock']),
      warning: WARNING_KEYS.PDF_UNSUPPORTED_SCRIPT,
    });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'pdf' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    expect(sendResponse).toHaveBeenCalledWith({
      success: true,
      warning: WARNING_KEYS.PDF_UNSUPPORTED_SCRIPT,
    });
  });

  it('reports the parser-content warning key when the parser could not read some turns (D-39)', async () => {
    // Platform isn't 'claude', so no enrichment runs — this warning can only
    // have come from ParseResult.warnings.
    const pairs = [createTestQAPair(0, 'Q', 'A')];
    const conversation = createTestConversation(pairs);
    mockParse.mockReturnValue({
      success: true,
      conversation,
      warnings: ['Turn 1: the answer could not be read'],
    });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['# hi']) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    // Pinned so an undeclared/undefined key can't pass this assertion by
    // matching `warning: undefined` on a response that never set it at all.
    expect(WARNING_KEYS.PARSER_CONTENT).toBe('warningParserContentUnreadable');
    expect(sendResponse).toHaveBeenCalledWith({
      success: true,
      warning: WARNING_KEYS.PARSER_CONTENT,
    });
  });
});

describe('content-script print', () => {
  const print = async (request: object = {}): Promise<unknown> => {
    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'print_conversation', format: 'txt', ...request }, {}, sendResponse);
    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    return sendResponse.mock.calls[0]?.[0];
  };
  const pairs = [createTestQAPair(0, 'Q', 'A')];

  beforeEach(() => {
    mockParse.mockReset();
    mockExport.mockReset();
    connectTransfer();
    vi.mocked(chrome.runtime.sendMessage).mockReset();
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true } as never);
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });
  });

  it('hands the chat to the print page and opens nothing itself', async () => {
    const openWindow = vi.spyOn(window, 'open');
    expect(await print()).toEqual({ success: true });
    const [message] = vi.mocked(chrome.runtime.sendMessage).mock.calls[0] as unknown as [
      { type: string; chat: string },
    ];
    expect(message.type).toBe('open_print_page');
    const { collect } = await import('../../../../src/shared/transfer');
    const job = await collect<PrintJob>(1, message.chat);
    expect(job.format).toBe('txt');
    expect(job.chat.pairs.map((pair) => pair.question.content)).toEqual(['Q']);
    expect(openWindow).not.toHaveBeenCalled();
    expect(mockExport).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the page cannot be read',
      { success: false, error: 'no container' },
      {},
      ERROR_KEYS.NO_CONVERSATION,
    ],
    [
      'there are no messages',
      { success: true, conversation: createTestConversation([]) },
      {},
      ERROR_KEYS.NOTHING_TO_EXPORT,
    ],
    [
      'the selection matches nothing',
      { success: true, conversation: createTestConversation(pairs) },
      { selectedPairIds: [] },
      ERROR_KEYS.NOTHING_TO_EXPORT,
    ],
  ])('fails, and opens no page, when %s', async (_, parsed, request, error) => {
    mockParse.mockReturnValue(parsed);
    expect(await print(request)).toEqual({ success: false, error });
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('fails when the print page cannot be opened', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({
      success: false,
      error: 'statusPrintFailed',
    } as never);
    expect(await print()).toEqual({ success: false, error: 'statusPrintFailed' });
  });
});

describe('content-script concurrent export/print isolation (lo-08b0)', () => {
  let printWindowStub: {
    document: { write: ReturnType<typeof vi.fn> };
    addEventListener: ReturnType<typeof vi.fn>;
    location: { href: string };
    close: ReturnType<typeof vi.fn>;
    print: ReturnType<typeof vi.fn>;
  };
  const spyOnWindowOpen = () => vi.spyOn(window, 'open');
  let openSpy: ReturnType<typeof spyOnWindowOpen>;

  beforeEach(() => {
    mockParse.mockReset();
    mockExport.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();

    printWindowStub = {
      document: { write: vi.fn() },
      addEventListener: vi.fn(),
      location: { href: '' },
      close: vi.fn(),
      print: vi.fn(),
    };
    openSpy = spyOnWindowOpen().mockReturnValue(printWindowStub as unknown as Window);
  });

  afterEach(() => {
    openSpy.mockRestore();
  });

  it('does not let a second export overwrite the first export in-flight conversation', async () => {
    const conversationA = {
      ...createTestConversation([createTestQAPair(0, 'Q-A', 'Answer-A')]),
      title: 'Conversation A',
    };
    const conversationB = {
      ...createTestConversation([
        createTestQAPair(0, 'Q-B1', 'Answer-B1'),
        createTestQAPair(1, 'Q-B2', 'Answer-B2'),
      ]),
      title: 'Conversation B',
    };
    mockParse
      .mockReturnValueOnce({ success: true, conversation: conversationA })
      .mockReturnValueOnce({ success: true, conversation: conversationB });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']) });

    const listener = await loadMessageListener();
    const sendResponseA = vi.fn();
    const sendResponseB = vi.fn();

    // Fire both without awaiting the first — an impatient double-click on Export.
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponseA);
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponseB);

    await vi.waitFor(() => {
      expect(sendResponseA).toHaveBeenCalled();
      expect(sendResponseB).toHaveBeenCalled();
    });

    expect(mockExport).toHaveBeenCalledTimes(2);
    const exportedConversations = mockExport.mock.calls.map((call) => call[0] as unknown);
    // Each export call must see its OWN parsed conversation — never the
    // other call's, and never both calls exporting the same (wrong) one.
    expect(exportedConversations).toContainEqual({
      ...withStableIds(conversationA),
      exportedAt: expect.any(Date) as Date,
    });
    expect(exportedConversations).toContainEqual({
      ...withStableIds(conversationB),
      exportedAt: expect.any(Date) as Date,
    });
  });

  it('does not let a concurrent export corrupt another in flight', async () => {
    const conversationFirst = {
      ...createTestConversation([createTestQAPair(0, 'Print-Q', 'Print-A')]),
      title: 'Print conversation',
    };
    const conversationSecond = {
      ...createTestConversation([createTestQAPair(0, 'Export-Q', 'Export-A')]),
      title: 'Export conversation',
    };
    mockParse
      .mockReturnValueOnce({ success: true, conversation: conversationFirst })
      .mockReturnValueOnce({ success: true, conversation: conversationSecond });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']), mimeType: 'text/html' });

    const listener = await loadMessageListener();
    const firstDone = vi.fn();
    const secondDone = vi.fn();

    // The second starts while the first is mid-flight.
    listener({ type: 'export_conversation', format: 'html' }, {}, firstDone);
    listener({ type: 'export_conversation', format: 'md' }, {}, secondDone);

    await vi.waitFor(() => {
      expect(firstDone).toHaveBeenCalled();
      expect(secondDone).toHaveBeenCalled();
    });

    expect(mockExport).toHaveBeenCalledTimes(2);
    const exportedConversations = mockExport.mock.calls.map((call) => call[0] as unknown);
    expect(exportedConversations).toContainEqual({
      ...withStableIds(conversationFirst),
      exportedAt: expect.any(Date) as Date,
    });
    expect(exportedConversations).toContainEqual({
      ...withStableIds(conversationSecond),
      exportedAt: expect.any(Date) as Date,
    });
  });
});

/** The id the content script gives pair `i` of `pairs` (what the popup sends back). */
function stableId(pairs: ReturnType<typeof createTestQAPair>[], i: number): string {
  return SelectionService.assignStableIds(pairs)[i]!.id;
}

describe('content-script Q&A pair selection (lo-adf1)', () => {
  beforeEach(() => {
    mockParse.mockReset();
    mockExport.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
  });

  it('finds a picked question again when the language changed since the list was made', async () => {
    const pairs = [createTestQAPair(0, 'Q', 'A')];
    let language = 'es';
    const { local } = chrome.storage;
    const original = { ...local };
    Object.assign(local, {
      get: () => Promise.resolve({ [STORAGE_KEYS.LANGUAGE_PREFERENCE]: language }),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const locale = /_locales\/(\w+)\//.exec(url)?.[1] ?? '';
        const bundle = { attachedFiles: { message: `${locale}: $1` } };
        return Promise.resolve({ ok: true, json: () => Promise.resolve(bundle) });
      })
    );
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['# hi']) });

    const listener = await loadMessageListener();
    // After the listener, which starts from fresh modules: the same `i18n` it uses.
    const { getMessage } = await import('../../../../src/shared/i18n');
    mockParse.mockImplementation(() => {
      pairs[0]!.question.content = getMessage('attachedFiles', 'a.pdf');
      return { success: true, conversation: createTestConversation(pairs) };
    });
    const send = async (message: unknown): Promise<unknown> => {
      const sendResponse = vi.fn();
      listener(message, {}, sendResponse);
      await vi.waitFor(() => {
        expect(sendResponse).toHaveBeenCalled();
      });
      return sendResponse.mock.calls[0]![0];
    };
    const list = (await send({ type: 'get_conversation' })) as {
      data: Conversation;
      language: string;
    };
    expect(list.data.pairs[0]!.question.content).toBe('es: a.pdf');
    language = 'de';
    const selectedPairIds = [list.data.pairs[0]!.id];
    // The popup reads the page again after a language change; the user can
    // press Export while it still shows the old list.
    const reread = send({ type: 'get_conversation' });
    const exported = send({
      type: 'export_conversation',
      format: 'md',
      selectedPairIds,
      listLanguage: list.language,
    });
    expect(await exported).toEqual({ success: true });
    expect(((await reread) as typeof list).data.pairs[0]!.question.content).toBe('de: a.pdf');
    vi.unstubAllGlobals();
    Object.assign(local, original);
  });

  it('export includes only pairs with selected === true', async () => {
    const pairs = [
      createTestQAPair(0, 'Q1', 'A1', true),
      createTestQAPair(1, 'Q2', 'A2', false),
      createTestQAPair(2, 'Q3', 'A3', true),
    ];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });

    const exportedPairs = mockExport.mock.calls[0]?.[1] as typeof pairs;
    expect(exportedPairs).toHaveLength(2);
    expect(exportedPairs.every((p) => p.selected)).toBe(true);
    expect(exportedPairs.map((p) => p.index)).toEqual([0, 2]);
  });

  it('applies selectedPairIds sent from the popup, overriding the parsed selected flags', async () => {
    const pairs = [
      createTestQAPair(0, 'Q1', 'A1', true),
      createTestQAPair(1, 'Q2', 'A2', true),
      createTestQAPair(2, 'Q3', 'A3', true),
    ];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener(
      {
        type: 'export_conversation',
        format: 'md',
        selectedPairIds: [stableId(pairs, 0), stableId(pairs, 2)],
      },
      {},
      sendResponse
    );

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });

    const exportedPairs = mockExport.mock.calls[0]?.[1] as typeof pairs;
    expect(exportedPairs.map((p) => p.index)).toEqual([0, 2]);
  });

  it('keeps the selection when a new pair is appended before export', async () => {
    const before = [createTestQAPair(0, 'Q1', 'A1'), createTestQAPair(1, 'Q2', 'A2')];
    const ids = [stableId(before, 0)];
    const after = [...before, createTestQAPair(2, 'Q3', 'A3')];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(after) });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md', selectedPairIds: ids }, {}, sendResponse);
    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({ success: true });
    });

    const exportedPairs = mockExport.mock.calls[0]?.[1] as typeof before;
    expect(exportedPairs.map((p) => p.question.content)).toEqual(['Q1']);
  });

  it('does not swap in a pair whose content changed since the popup read it', async () => {
    const before = [createTestQAPair(0, 'Q1', 'A1'), createTestQAPair(1, 'Q2', 'A2')];
    const ids = [stableId(before, 1)];
    const after = [createTestQAPair(0, 'Q1', 'A1'), createTestQAPair(1, 'Q2 edited', 'A2')];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(after) });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md', selectedPairIds: ids }, {}, sendResponse);
    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });

    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: ERROR_KEYS.NOTHING_TO_EXPORT,
    });
    expect(mockExport).not.toHaveBeenCalled();
  });

  it('tells apart pairs with identical questions by occurrence', async () => {
    const pairs = [createTestQAPair(0, 'Same', 'A1'), createTestQAPair(1, 'Same', 'A2')];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener(
      { type: 'export_conversation', format: 'md', selectedPairIds: [stableId(pairs, 1)] },
      {},
      sendResponse
    );
    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });

    const exportedPairs = mockExport.mock.calls[0]?.[1] as typeof pairs;
    expect(exportedPairs.map((p) => p.answer.content)).toEqual(['A2']);
  });

  // TYPE-1 (medium): this used to export nothing but still report success —
  // a header/metadata-only file with `{success: true}`. An empty selection is
  // a failure now, not a degraded success (D-19 in the payload).
  it('fails rather than exporting an empty document when selectedPairIds deselects every pair', async () => {
    const pairs = [createTestQAPair(0, 'Q1', 'A1', true)];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md', selectedPairIds: [] }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });

    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: ERROR_KEYS.NOTHING_TO_EXPORT,
    });
    expect(mockExport).not.toHaveBeenCalled();
  });
});

// BUILD-1 finding #4: htmlContent is the largest field on every Message and
// the popup never reads it (it only shows title/meta/pair text and sends
// `format` + `selectedPairIds` back for export/print, which re-parse the page
// themselves). Serializing it across the messaging boundary on every popup
// open is pure waste that grows unbounded with conversation length.
describe('content-script get_conversation response strips htmlContent', () => {
  beforeEach(() => {
    mockParse.mockReset();
  });

  it('does not include question/answer htmlContent in the popup response', async () => {
    const pair = createTestQAPair(0, 'Q', 'A');
    const pairs = [
      {
        ...pair,
        question: { ...pair.question, htmlContent: '<p>Q html</p>' },
        answer: { ...pair.answer, htmlContent: '<p>A html</p>' },
      },
    ];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'get_conversation' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });

    const response = sendResponse.mock.calls[0]?.[0] as {
      success: boolean;
      data: {
        pairs: {
          question: { htmlContent?: string; content: string };
          answer: { htmlContent?: string };
        }[];
      };
    };
    expect(response.success).toBe(true);
    expect(response.data.pairs[0]?.question.htmlContent).toBeUndefined();
    expect(response.data.pairs[0]?.answer.htmlContent).toBeUndefined();
    // The rest of the message survives -- this is a strip, not a truncation.
    expect(response.data.pairs[0]?.question.content).toBe('Q');
  });

  it('stops answering with the previous chat once a re-parse finds nothing (SPA navigation)', async () => {
    mockParse.mockReturnValue({
      success: true,
      conversation: createTestConversation([createTestQAPair(0, 'Q', 'A')]),
    });
    const listener = await loadMessageListener();
    const ask = async (): Promise<{ data?: unknown }> => {
      const sendResponse = vi.fn();
      listener({ type: 'get_conversation' }, {}, sendResponse);
      await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
      return sendResponse.mock.calls[0]?.[0] as { data?: unknown };
    };

    expect((await ask()).data).toBeTruthy();

    mockParse.mockReturnValue({ success: false, error: 'no container' });
    expect((await ask()).data).toBeFalsy();
  });
});

// lo-9001: the sandboxed Deep Research frame's report arrives over extension
// messaging; a `postMessage` from the frame only says which <iframe> its token
// belongs to. Nothing a page or frame posts is ever used as report content.
describe('content-script Deep Research frame relay (lo-9001)', () => {
  const SANDBOX_ORIGIN = 'https://connector-openai-deep-research.web-sandbox.oaiusercontent.com';

  beforeEach(() => {
    mockParse.mockReset();
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation([]) });
    document.body.innerHTML = '<iframe title="internal://deep-research"></iframe>'.repeat(2);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  function frameAt(index: number): HTMLIFrameElement {
    const frame = document.querySelectorAll('iframe')[index];
    if (!frame) throw new Error('fixture iframe missing');
    return frame;
  }

  function post(frame: HTMLIFrameElement, data: unknown, origin = SANDBOX_ORIGIN): void {
    window.dispatchEvent(
      new MessageEvent('message', { origin, data, source: frame.contentWindow })
    );
  }

  const tokenMessage = (token: string) => ({ type: 'ai-chat-exporter:frame-token', token });
  const report = (token: string, text: string) => ({ type: 'deep_research_report', token, text });
  const stashed = (index: number) => frameAt(index).getAttribute(EMBEDDED_FRAME_REPORT_ATTR);

  it.each(['token first', 'report first'])(
    'stashes the report on the matching iframe only (%s)',
    async (order) => {
      const listener = await loadMessageListener();
      const steps = [
        () => post(frameAt(1), tokenMessage('t1')),
        () => listener(report('t1', 'The real report text.'), {}, vi.fn()),
      ];
      if (order === 'report first') steps.reverse();
      steps.forEach((step) => step());

      expect(stashed(1)).toBe('The real report text.');
      expect(stashed(0)).toBeNull();
    }
  );

  it('never takes report content from a posted message', async () => {
    await loadMessageListener();
    post(frameAt(0), tokenMessage('t1'));
    post(frameAt(0), report('t1', 'Posted text.'));
    post(frameAt(0), { ...tokenMessage('t1'), text: 'Posted text.', html: '<p>Posted</p>' });
    post(frameAt(0), { type: 'ai-chat-exporter:deep-research-report', text: 'Posted text.' });

    expect(frameAt(0).attributes).toHaveLength(1);
  });

  it('ignores a token from a host that is not the sandbox', async () => {
    const listener = await loadMessageListener();
    post(frameAt(0), tokenMessage('t1'), 'https://evil.example.com');
    listener(report('t1', 'Report.'), {}, vi.fn());

    expect(stashed(0)).toBeNull();
  });
});

/**
 * The language setting reaches the exported file.
 *
 * The exporters run here, in the content script — so this, not the popup, is
 * what decides whether a Spanish-pinned user gets `Usuario` or `User` in their
 * PDF. `chrome.i18n` is mocked as an English browser throughout, so any Spanish
 * observed at export time can only have come from the override.
 */
describe('content-script export language', () => {
  const realBundle = (locale: string) =>
    readFileSync(resolve(__dirname, `../../../../_locales/${locale}/messages.json`), 'utf-8');

  beforeEach(() => {
    mockParse.mockReset();
    mockExport.mockReset();
    Object.assign(chrome, {
      i18n: {
        getUILanguage: () => 'en',
        getMessage: (key: string) => `${key}[browser-en]`,
      },
    });
    vi.stubGlobal('fetch', (url: string) => {
      const locale = /_locales\/([a-z]+)\/messages\.json$/.exec(url)?.[1];
      if (!locale) return Promise.resolve({ ok: false, status: 404 });
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(JSON.parse(realBundle(locale))),
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Answers every `storage.local.get` with this one key. Harmless for the other
   * reads in this path: `getUserPreferences` looks up `user_preferences`, finds
   * nothing, and falls back to its defaults exactly as it does elsewhere here.
   */
  function storedLanguage(value: string | undefined): void {
    (chrome.storage.local.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      language_preference: value,
    });
  }

  /**
   * Asserted from inside the exporter call rather than after it: what matters
   * is that the language is already pinned at the moment the document is
   * rendered, not merely that it was applied at some point during the export.
   */
  async function roleNameSeenByExporter(type: string): Promise<string> {
    const pairs = [createTestQAPair(0, 'Q', 'A')];
    mockParse.mockReturnValue({ success: true, conversation: createTestConversation(pairs) });

    let seen = '';
    const listener = await loadMessageListener();
    // Same module registry as the content script just loaded, so this is the
    // very i18n instance its exporters resolve through.
    const { getMessage } = await import('../../../../src/shared/i18n');
    mockExport.mockImplementation(() => {
      seen = getMessage('roleUser');
      return Promise.resolve({ success: true, blob: new Blob(['x']) });
    });

    const sendResponse = vi.fn();
    listener({ type, format: 'md' }, {}, sendResponse);
    await vi.waitFor(() => {
      expect(mockExport).toHaveBeenCalled();
    });
    return seen;
  }

  it('renders the export in the pinned language, not the browser one', async () => {
    storedLanguage('es');

    expect(await roleNameSeenByExporter('export_conversation')).toBe('Usuario');
  });

  it('keeps the language of a file in progress when the list is asked for in another', async () => {
    storedLanguage('es');
    mockParse.mockReturnValue({
      success: true,
      conversation: createTestConversation([createTestQAPair(0, 'Q', 'A')]),
    });
    const listener = await loadMessageListener();
    const { getMessage } = await import('../../../../src/shared/i18n');
    let writeOn: () => void = () => undefined;
    let label = '';
    mockExport.mockImplementation(async () => {
      await new Promise<void>((done) => (writeOn = done));
      label = getMessage('roleUser');
      return { success: true, blob: new Blob(['x']) };
    });

    const exported = vi.fn();
    listener({ type: 'export_conversation', format: 'md' }, {}, exported);
    await vi.waitFor(() => {
      expect(mockExport).toHaveBeenCalled();
    });
    storedLanguage('de');
    const listed = vi.fn();
    listener({ type: 'get_conversation' }, {}, listed);
    await new Promise((done) => setTimeout(done, 20));
    writeOn();
    await vi.waitFor(() => {
      expect(listed).toHaveBeenCalledWith(expect.objectContaining({ language: 'de' }));
    });

    expect(exported).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(label).toBe('Usuario');
  });

  it('leaves the browser in charge when the setting is auto', async () => {
    storedLanguage('auto');

    expect(await roleNameSeenByExporter('export_conversation')).toBe('roleUser[browser-en]');
  });

  it('does the same for an install that never touched the setting', async () => {
    storedLanguage(undefined);

    expect(await roleNameSeenByExporter('export_conversation')).toBe('roleUser[browser-en]');
  });
});

describe('content-script scroll-to-load wiring', () => {
  beforeEach(() => {
    mockParse.mockReset();
    mockExport.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  /**
   * A scroller the scroll-to-load pass will accept, plus a count of how many
   * times anything wrote to its `scrollTop` -- which is the user-visible side
   * effect this wiring is about.
   */
  function mountScroller(): { scrolls: () => number } {
    const scroller = document.createElement('div');
    scroller.className = 'thread-scroll-container';
    Object.defineProperty(scroller, 'clientHeight', { value: 1000, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 5000, configurable: true });
    let scrollTop = 0;
    let writes = 0;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (next: number) => {
        writes += 1;
        scrollTop = Math.min(Math.max(next, 0), 4000);
      },
    });
    document.body.appendChild(scroller);
    return { scrolls: () => writes };
  }

  it('does not scroll the page on the load-time parse', async () => {
    // The parse that runs when the content script loads is only a warm cache.
    // Walking the conversation there would hijack the scroll of every chat
    // page the user opens, for an export nobody has asked for yet.
    const { scrolls } = mountScroller();
    mockParse.mockReturnValue({
      success: true,
      conversation: createTestConversation([createTestQAPair(0, 'Q', 'A')]),
    });

    await loadMessageListener();

    expect(scrolls()).toBe(0);
  });

  it('scrolls when the popup actually asks for the conversation', async () => {
    const { scrolls } = mountScroller();
    mockParse.mockReturnValue({
      success: true,
      conversation: createTestConversation([createTestQAPair(0, 'Q', 'A')]),
    });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'get_conversation' }, {}, sendResponse);

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    expect(scrolls()).toBeGreaterThan(0);
  });
});

describe('content-script host-page hygiene (#286 findings 14 and 11)', () => {
  beforeEach(() => {
    mockParse.mockReset();
    mockExport.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs nothing to the host page console on load or a successful export', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    mockParse.mockReturnValue({
      success: true,
      conversation: createTestConversation([createTestQAPair(0, 'Q', 'A')]),
    });
    mockExport.mockResolvedValue({ success: true, blob: new Blob(['x']) });

    const listener = await loadMessageListener();
    const sendResponse = vi.fn();
    listener({ type: 'export_conversation', format: 'md' }, {}, sendResponse);
    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({ success: true });
    });

    expect(log).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalled();
  });
});

describe('content-script parses lazily', () => {
  it('does not parse or message the background at load', async () => {
    mockParse.mockReset();
    await loadMessageListener();
    expect(mockParse).not.toHaveBeenCalled();
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });
});

/** The conversation as the content script hands it on: pairs carry stable ids. */
function withStableIds<T extends { pairs: Parameters<typeof SelectionService.assignStableIds>[0] }>(
  conversation: T
): T {
  return { ...conversation, pairs: SelectionService.assignStableIds(conversation.pairs) };
}
