import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { GrokParser } from '../../../../src/core/parsers/grok';
import { GrokApiService } from '../../../../src/core/services/grok-api-service';
import { readChatList } from '../../../../src/extension/content/chat-list';
import type { Conversation } from '../../../../src/core/types';

const HTML = readFileSync('tests/fixtures/dom-snapshots/grok/chat-2026-12.html', 'utf8');
const SOURCE = 'flowchart LR\n  Pebble --> Shine$&';
const CITED = 'https://www.example.org/towers';

/** The chat of the fixture, as the API returns it. */
const responses = (): Record<string, unknown>[] =>
  [1, 2, 3, 4, 5].flatMap((i) => [
    {
      responseId: `q${i}`,
      parentResponseId: i > 1 ? `a${i - 1}` : undefined,
      sender: 'human',
      message: 'question',
      createTime: `2026-12-23T10:0${i}:00.000Z`,
    },
    {
      responseId: `a${i}`,
      parentResponseId: `q${i}`,
      sender: 'assistant',
      message: i === 1 ? `Guide\n\n\`\`\`mermaid\n${SOURCE}\n\`\`\`\n` : 'answer',
      createTime: i === 5 ? 'never' : `2026-12-23T10:0${i}:30.000Z`,
      ...(i === 2 && {
        webSearchResults: [
          { url: CITED, title: 'Pebble towers' },
          { url: 'https://example.net/unused', title: 'Unused' },
        ],
        cardAttachmentsJson: [
          JSON.stringify({ type: 'render_inline_citation', url: CITED }),
          JSON.stringify({ type: 'render_inline_citation', url: CITED }),
          JSON.stringify({ type: 'render_inline_citation', url: 'javascript:alert(1)' }),
          'not json',
        ],
      }),
    },
  ]);

const fetchMock = vi.fn();
const json = (data: unknown, ok = true): unknown => ({
  ok,
  status: ok ? 200 : 500,
  json: () => Promise.resolve(data),
});

/** Answers like Grok; `all` is the chat the API knows. */
function serve(all: Record<string, unknown>[], pictureOk = true): void {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (url.startsWith('https://assets.grok.com/')) {
      return Promise.resolve({
        ok: pictureOk,
        blob: () => Promise.resolve(new Blob(['x'], { type: pictureOk ? 'image/png' : '' })),
      });
    }
    if (url.endsWith('/c1/response-node')) {
      return Promise.resolve(
        json({ responseNodes: all.map(({ responseId }) => ({ responseId })) })
      );
    }
    expect(url).toBe('https://grok.com/rest/app-chat/conversations/c1/load-responses');
    const { responseIds } = JSON.parse(init!.body as string) as { responseIds: string[] };
    expect(responseIds).toEqual(all.map((r) => r.responseId));
    return Promise.resolve(json({ responses: all }));
  });
}

function chat(url = 'https://grok.com/c/c1?rid=a5'): Conversation {
  const { document } = new JSDOM(HTML, { url }).window;
  return new GrokParser(document).parse().conversation!;
}

/** The chat without its diagram, whose missing source is a gap of its own. */
function chatWithoutDiagram(): Conversation {
  const conversation = chat();
  conversation.pairs.shift();
  return conversation;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GrokApiService.enrich', () => {
  it('adds diagram sources, cited pages, times and attached pictures', async () => {
    serve(responses());
    const { conversation, complete } = await GrokApiService.enrich(chat());
    const { pairs } = conversation;
    expect(complete).toBe(true);
    expect(pairs[0]!.answer.content).toContain(SOURCE);
    expect(pairs[0]!.answer.content).not.toContain('[Diagram]');
    const html = new JSDOM(pairs[0]!.answer.htmlContent).window.document;
    expect(html.querySelector('.language-mermaid')!.textContent).toBe(SOURCE);
    expect(pairs[1]!.answer.metadata?.webSearches).toEqual([
      {
        query: 'Web search',
        resultCount: 1,
        results: [{ title: 'Pebble towers', url: CITED, domain: 'example.org' }],
      },
    ]);
    expect(pairs[0]!.question.timestamp).toEqual(new Date('2026-12-23T10:01:00.000Z'));
    expect(pairs[4]!.answer.timestamp).toBeUndefined();
    expect(pairs[3]!.question.metadata?.media?.[0]).toEqual({
      kind: 'image',
      src: 'data:image/png;base64,eA==',
      alt: 'red-square.png',
    });
  });

  it('exports what the page had, and says so, when the API fails', async () => {
    fetchMock.mockResolvedValue(json({}, false));
    const original = chat();
    const { conversation, complete } = await GrokApiService.enrich(original);
    expect(complete).toBe(false);
    expect(conversation.pairs).toEqual(original.pairs);
  });

  it('says so when a picture cannot be read', async () => {
    serve(responses(), false);
    expect((await GrokApiService.enrich(chat())).complete).toBe(false);
  });

  it('says so when the page left out a question', async () => {
    serve(responses());
    const short = chat();
    short.pairs.splice(1, 1);
    expect((await GrokApiService.enrich(short)).complete).toBe(false);
  });

  it('says so when the page left out the last question', async () => {
    serve(responses());
    const short = chat();
    short.pairs.pop();
    expect((await GrokApiService.enrich(short)).complete).toBe(false);
  });

  it('says so when an exchange is there twice', async () => {
    serve(responses());
    const twice = chat();
    twice.pairs.splice(4, 0, twice.pairs[3]!, twice.pairs[4]!);
    expect((await GrokApiService.enrich(twice)).complete).toBe(false);
  });

  it('says so when the API knows none of the questions', async () => {
    serve([]);
    expect((await GrokApiService.enrich(chatWithoutDiagram())).complete).toBe(false);
  });

  it.each([{ responseNodes: null }, { responseNodes: [] }])(
    'says so when the API answers in another shape: %j',
    async (answer) => {
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(
          url.startsWith('https://assets')
            ? { ok: true, blob: () => Promise.resolve(new Blob(['x'], { type: 'image/png' })) }
            : json(answer)
        )
      );
      expect((await GrokApiService.enrich(chatWithoutDiagram())).complete).toBe(false);
    }
  );

  it('has nothing to compare a shared chat with', async () => {
    serve([]);
    const shared = chat('https://grok.com/share/x');
    shared.pairs = shared.pairs.slice(2, 3);
    expect((await GrokApiService.enrich(shared)).complete).toBe(true);
  });

  it('does not miss the questions of another branch', async () => {
    serve([
      ...responses(),
      { responseId: 'q9', parentResponseId: 'a1', sender: 'human', message: 'edited' },
    ]);
    expect((await GrokApiService.enrich(chat())).complete).toBe(true);
  });

  it('reads the chat id of a chat and of a project chat', () => {
    expect(GrokApiService.conversationIdFrom('https://grok.com/c/c1?rid=2')).toBe('c1');
    expect(GrokApiService.conversationIdFrom('https://grok.com/project/p?chat=c1')).toBe('c1');
    expect(GrokApiService.conversationIdFrom('https://grok.com/share/x')).toBeNull();
  });
});

describe("Grok's chat list", () => {
  const list = (stopped = () => false): ReturnType<typeof readChatList> =>
    readChatList('grok', () => undefined, stopped, new JSDOM('').window.document);

  it('follows the page tokens to the end', async () => {
    fetchMock.mockImplementation((url: string) => {
      const token = new URL(url).searchParams.get('pageToken');
      return Promise.resolve(
        json(
          token === 't/1'
            ? { conversations: [{ conversationId: 'b', title: '' }] }
            : {
                conversations: [{ conversationId: 'a', title: ' Moon\n pie ' }],
                nextPageToken: 't/1',
              }
        )
      );
    });
    expect(await list()).toEqual([
      { id: 'a', title: 'Moon pie', url: 'https://grok.com/c/a' },
      { id: 'b', title: 'b', url: 'https://grok.com/c/b' },
    ]);
  });

  it('fails rather than return a list cut short', async () => {
    fetchMock.mockResolvedValue(json({ error: 'x' }));
    await expect(list()).rejects.toThrow();
    fetchMock.mockResolvedValue(json({}, false));
    await expect(list()).rejects.toThrow();
    fetchMock.mockResolvedValue(json({ conversations: [], nextPageToken: 'same' }));
    await expect(list()).rejects.toThrow();
  });
});
