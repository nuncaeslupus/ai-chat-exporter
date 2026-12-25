/**
 * Claude API Service Tests
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ClaudeApiService } from '../../../../src/core/services/claude-api-service';
import { ConversationStructureService } from '../../../../src/core/services/conversation-structure-service';
import { loadMarkdownToSafeHtml } from '../../../../src/core/utils/markdown-to-html';
import type { Conversation, QAPair } from '../../../../src/core/types';
import type {
  ClaudeApiConversationResponse,
  ClaudeApiChatMessage,
} from '../../../../src/core/types';

function makeConversation(pairs: QAPair[]): Conversation {
  return {
    id: 'conv-1',
    title: 'Test conversation',
    platform: 'claude',
    pairs,
    exportedAt: new Date('2025-01-01T00:00:00Z'),
    url: 'https://claude.ai/chat/00000000-0000-4000-8000-000000000000',
  };
}

/**
 * Content-block builders shaped like the LIVE API, verified 2026-07-31 against
 * a real 12-exchange conversation: `message.text` was `""` on all 24 messages
 * and the real content lived in `content[]` blocks — text, thinking, tool_use
 * and tool_result. The fixtures below must keep that shape, because a fixture
 * that populates `text` is exactly what let PAR-2's first attempt pass CI while
 * producing entirely blank exports against the real product.
 */
function textBlock(text: string): ClaudeApiChatMessage['content'][number] {
  return { type: 'text', text };
}

function makeApiMessage(
  uuid: string,
  index: number,
  sender: 'human' | 'assistant',
  content: ClaudeApiChatMessage['content'] = [],
  createdAt = '2026-01-01T00:00:00Z',
  text = ''
): ClaudeApiChatMessage {
  return {
    uuid,
    text,
    sender,
    index,
    created_at: createdAt,
    updated_at: createdAt,
    content,
  };
}

function artifactContent(title: string, content: string, id = title) {
  return {
    type: 'tool_use' as const,
    name: 'artifacts',
    input: {
      id,
      type: 'text/markdown',
      title,
      content,
    },
  };
}

function makeNextDataDocument(organizationId: string): Document {
  const doc = document.implementation.createHTMLDocument('test');
  const script = doc.createElement('script');
  script.id = '__NEXT_DATA__';
  script.textContent = JSON.stringify({ props: { pageProps: { organizationId } } });
  doc.body.appendChild(script);
  return doc;
}

/** No __NEXT_DATA__/localStorage hit, only a `data-organization-id` element —
 * a source that must resolve without ever falling through to the full-page
 * HTML scrape. */
function makeDataAttributeDocument(organizationId: string): Document {
  const doc = document.implementation.createHTMLDocument('test');
  const el = doc.createElement('div');
  el.setAttribute('data-organization-id', organizationId);
  doc.body.appendChild(el);
  return doc;
}

/** Replaces `documentElement.innerHTML` with a getter that records access,
 * so a test can assert the full document was (or was not) serialized. */
function spyOnInnerHtmlAccess(doc: Document): { wasAccessed: () => boolean } {
  let accessed = false;
  Object.defineProperty(doc.documentElement, 'innerHTML', {
    configurable: true,
    get() {
      accessed = true;
      return '';
    },
  });
  return { wasAccessed: () => accessed };
}

const toHtml = await loadMarkdownToSafeHtml();

describe('ClaudeApiService', () => {
  describe('extractOrganizationId()', () => {
    it('does not serialize the whole document when a cheap source (data-organization-id attribute) resolves the org id', () => {
      // Regression guard for the full-page-serialization bug: the org id here
      // is only discoverable via the data-attribute check, which used to run
      // *after* the expensive innerHTML scrape. If that scrape still ran
      // first, this would fail.
      const doc = makeDataAttributeDocument('33333333-3333-4333-8333-333333333333');
      const innerHtml = spyOnInnerHtmlAccess(doc);

      const orgId = ClaudeApiService.extractOrganizationId(doc);

      expect(orgId).toBe('33333333-3333-4333-8333-333333333333');
      expect(innerHtml.wasAccessed()).toBe(false);
    });

    it('caches the resolved organization id so a second call does not re-scan the document', () => {
      const doc = makeNextDataDocument('22222222-2222-4222-8222-222222222222');
      const getElementByIdSpy = vi.spyOn(doc, 'getElementById');

      const first = ClaudeApiService.extractOrganizationId(doc);
      const second = ClaudeApiService.extractOrganizationId(doc);

      expect(first).toBe('22222222-2222-4222-8222-222222222222');
      expect(second).toBe(first);
      expect(getElementByIdSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('extractIdsFromPage() — organization resolution (D-25)', () => {
    const url = 'https://claude.ai/chat/00000000-0000-4000-8000-000000000000';

    function makeBlankDocument(): Document {
      return document.implementation.createHTMLDocument('test');
    }

    /** `chrome.runtime.sendMessage`'s overloaded declaration makes `vi.mocked()`
     * infer a `void` return type from the callback-style overload; cast to the
     * plain `vi.fn()` mock it actually is (see `tests/setup/vitest.setup.ts`). */
    function mockSendMessage(): ReturnType<typeof vi.fn> {
      return chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    }

    /** A detached `createHTMLDocument()` document has no working cookie jar
     * in jsdom, so `document.cookie` is faked the same way `spyOnInnerHtmlAccess`
     * fakes `innerHTML` above. */
    function makeDocumentWithCookie(cookie: string): Document {
      const doc = makeBlankDocument();
      Object.defineProperty(doc, 'cookie', { configurable: true, value: cookie });
      return doc;
    }

    it('uses the lastActiveOrg cookie before ever calling the API', async () => {
      const doc = makeDocumentWithCookie(
        'sessionKeyLC=abc; lastActiveOrg=11111111-1111-4111-8111-111111111111'
      );

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids).toEqual({
        organizationId: '11111111-1111-4111-8111-111111111111',
        conversationId: '00000000-0000-4000-8000-000000000000',
      });
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    });

    it('extracts the uuid out of an encoded/prefixed cookie value rather than requiring an exact match', async () => {
      // Confirmed live the cookie is a bare uuid with no prefix/encoding, but
      // the extraction is defensive against a future format change: it
      // searches the decoded value for a uuid substring instead of assuming
      // the whole value is one.
      const doc = makeDocumentWithCookie(
        'lastActiveOrg=org%3A22222222-2222-4222-8222-222222222222'
      );

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids?.organizationId).toBe('22222222-2222-4222-8222-222222222222');
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    });

    it('falls through to the API when the cookie value contains no uuid', async () => {
      const doc = makeDocumentWithCookie('lastActiveOrg=not-a-uuid');
      mockSendMessage().mockResolvedValueOnce({
        success: true,
        data: [{ uuid: 'api-org-1' }],
      });

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids?.organizationId).toBe('api-org-1');
    });

    it('uses the API-discovered organization id when the endpoint returns exactly one organization', async () => {
      const doc = makeBlankDocument();
      mockSendMessage().mockResolvedValueOnce({
        success: true,
        data: [{ uuid: 'api-org-1' }],
      });

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids).toEqual({
        organizationId: 'api-org-1',
        conversationId: '00000000-0000-4000-8000-000000000000',
      });
    });

    it('retries the organizations call after a transient failure instead of caching it for the page', async () => {
      const doc = makeBlankDocument();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockSendMessage().mockRejectedValueOnce(new Error('service worker restarted'));
      mockSendMessage().mockResolvedValueOnce({ success: true, data: [{ uuid: 'api-org-1' }] });

      expect(await ClaudeApiService.extractIdsFromPage(url, doc)).toBeNull();
      expect((await ClaudeApiService.extractIdsFromPage(url, doc))?.organizationId).toBe(
        'api-org-1'
      );
      warnSpy.mockRestore();
    });

    it('never uses the numeric "id" field in place of "uuid" (id is a number, not the API uuid)', async () => {
      const doc = makeBlankDocument();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      // Only entry has a numeric `id`, no `uuid` — must not be mistaken for one.
      mockSendMessage().mockResolvedValueOnce({
        success: true,
        data: [{ id: 42 }],
      });

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids).toBeNull();
      warnSpy.mockRestore();
    });

    it('prefers the organization the DOM scrape independently confirms when several are returned', async () => {
      const doc = makeDataAttributeDocument('api-org-2');
      mockSendMessage().mockResolvedValueOnce({
        success: true,
        data: [{ uuid: 'api-org-1' }, { uuid: 'api-org-2' }],
      });

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids?.organizationId).toBe('api-org-2');
    });

    it('prefers the top-level organization (no parent_organization_uuid) when the DOM gives no signal', async () => {
      const doc = makeBlankDocument();
      mockSendMessage().mockResolvedValueOnce({
        success: true,
        data: [{ uuid: 'sub-org', parent_organization_uuid: 'root-org' }, { uuid: 'root-org' }],
      });

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids?.organizationId).toBe('root-org');
    });

    it('falls back to the first organization when several are returned and none can be disambiguated', async () => {
      const doc = makeBlankDocument();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockSendMessage().mockResolvedValueOnce({
        success: true,
        data: [{ uuid: 'api-org-1' }, { uuid: 'api-org-2' }],
      });

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids?.organizationId).toBe('api-org-1');
      warnSpy.mockRestore();
    });

    it('falls back to the DOM scrape when the API call fails', async () => {
      const doc = makeNextDataDocument('dom-org-1');
      mockSendMessage().mockRejectedValueOnce(new Error('network error'));

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids?.organizationId).toBe('dom-org-1');
    });

    it('falls back to the DOM scrape when the API returns no organizations', async () => {
      const doc = makeNextDataDocument('dom-org-2');
      mockSendMessage().mockResolvedValueOnce({ success: true, data: [] });

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids?.organizationId).toBe('dom-org-2');
    });

    it('returns null and warns when the cookie, the API, and every DOM strategy all fail', async () => {
      const doc = makeBlankDocument();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockSendMessage().mockResolvedValueOnce({ success: false });

      const ids = await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(ids).toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Organization ID not found'));
      warnSpy.mockRestore();
    });

    it('does not re-hit the organizations endpoint for a second export in the same document/session', async () => {
      const doc = makeBlankDocument();
      const sendMessageMock = mockSendMessage().mockResolvedValue({
        success: true,
        data: [{ uuid: 'api-org-1' }],
      });

      await ClaudeApiService.extractIdsFromPage(url, doc);
      await ClaudeApiService.extractIdsFromPage(url, doc);

      expect(sendMessageMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('pairsFromApi — a question that is only files', () => {
    const originalChrome = globalThis.chrome;
    afterEach(() => {
      globalThis.chrome = originalChrome;
    });

    it('names the files instead of exporting a blank question', () => {
      const en = JSON.parse(
        readFileSync(resolve(__dirname, '../../../../_locales/en/messages.json'), 'utf-8')
      ) as Record<string, { message: string }>;
      globalThis.chrome = {
        ...originalChrome,
        i18n: {
          getUILanguage: () => 'en',
          getMessage: (key: string, sub?: string | string[]) =>
            (en[key]?.message ?? '').replace('$1', String(sub)),
        },
      } as unknown as typeof chrome;
      const filesOnly = {
        ...makeApiMessage('u1', 0, 'human'),
        files: [{ file_name: 'plan.pdf' }, { file_name: 'photo.png' }],
        attachments: [{ file_name: 'notes.txt' }],
      };
      const withText = {
        ...makeApiMessage('u2', 2, 'human', [], undefined, 'Look at this'),
        files: [{ file_name: 'map.png' }],
      };

      const pairs = ClaudeApiService.pairsFromApi(
        {
          uuid: 'conv-1',
          name: 'Test',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          chat_messages: [
            filesOnly,
            makeApiMessage('a1', 1, 'assistant', [], undefined, 'A1'),
            withText,
            makeApiMessage('a2', 3, 'assistant', [], undefined, 'A2'),
          ],
        },
        toHtml
      );

      expect(pairs.map((p) => p.question.content)).toEqual([
        'Attached: plan.pdf, photo.png, notes.txt',
        'Look at this\n\nAttached: map.png',
      ]);
    });
  });

  describe('messages built from the API are formatted (#432)', () => {
    const blocksOf = (question: string, answer: string) => {
      const pairs = ClaudeApiService.pairsFromApi(
        {
          uuid: 'conv-1',
          name: 'Test',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          chat_messages: [
            makeApiMessage('u1', 0, 'human', [textBlock(question)]),
            makeApiMessage('a1', 1, 'assistant', [textBlock(answer)]),
          ],
        },
        toHtml
      );
      const structured = ConversationStructureService.toStructured(makeConversation(pairs));
      return structured.pairs[0]!;
    };

    it('yields heading, list and code blocks, not one paragraph of source', () => {
      const { answer } = blocksOf('Hi', '## Plan\n\n- one\n- two\n\n```js\nlet a = 1;\n```');
      expect(answer.blocks.map((b) => b.type)).toEqual(['heading', 'list', 'code']);
    });

    it('keeps the lines of a question apart, also inside a list or bold text', () => {
      const { question } = blocksOf('one\ntwo\n\n- three\n  four\n\n**five\nsix**', 'Hi');
      const text = JSON.stringify(question.blocks);
      expect(question.blocks.slice(0, 2).map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
      expect(text).toContain('three four');
      expect(text).toContain('five six');
    });

    it('keeps a tag typed in the text', () => {
      const { question } = blocksOf('Why does <div class="x"> break?\n<br>', 'Because');
      expect(JSON.stringify(question.blocks)).toContain('<div class=\\"x\\">');
      expect(JSON.stringify(question.blocks)).toContain('<br>');
    });
  });

  describe('pairsFromApi — turns', () => {
    const chat = (
      messages: ClaudeApiChatMessage[],
      extra: Partial<ClaudeApiConversationResponse> = {}
    ): ClaudeApiConversationResponse => ({
      uuid: 'conv-1',
      name: 'Test',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      chat_messages: messages,
      ...extra,
    });
    const say = (uuid: string, text: string, parent?: string): ClaudeApiChatMessage => ({
      ...makeApiMessage(uuid, 0, uuid.startsWith('u') ? 'human' : 'assistant', [textBlock(text)]),
      ...(parent && { parent_message_uuid: parent }),
    });
    const read = (data: ClaudeApiConversationResponse): string[][] =>
      ClaudeApiService.pairsFromApi(data, toHtml).map((pair) => [
        pair.question.content,
        pair.answer.content,
      ]);

    it('joins a reply that goes on in further messages', () => {
      const messages = [
        say('u1', 'Q1'),
        say('a1', 'Start', 'u1'),
        say('a2', 'end', 'a1'),
        say('u2', 'Q2', 'a2'),
        say('a3', 'A2', 'u2'),
      ];
      expect(read(chat(messages, { current_leaf_message_uuid: 'a3' }))).toEqual([
        ['Q1', 'Start\n\nend'],
        ['Q2', 'A2'],
      ]);
    });

    it('takes the branch last viewed, without the other version of an answer', () => {
      const messages = [
        say('u1', 'Q1'),
        say('a1', 'Old', 'u1'),
        say('a2', 'New', 'u1'),
        say('u2', 'Q2', 'a2'),
        say('a3', 'A2', 'u2'),
      ];
      const expected = [
        ['Q1', 'New'],
        ['Q2', 'A2'],
      ];
      expect(read(chat(messages, { current_leaf_message_uuid: 'a3' }))).toEqual(expected);
      // Which one was viewed is unknown: one version, not both glued together.
      expect(read(chat(messages))).toEqual([['Q1', 'Old'], expected[1]]);
    });

    it('ignores the leaf when parent links are missing', () => {
      const messages = [say('u1', 'Q1'), say('a1', 'A1'), say('u2', 'Q2'), say('a2', 'A2')];
      expect(read(chat(messages, { current_leaf_message_uuid: 'a2' }))).toHaveLength(2);
    });

    it('keeps an unanswered question in place and leaves a turn in progress out', () => {
      const messages = [say('u1', 'Q1'), say('u2', 'Q2'), say('a2', 'A2'), say('u3', 'Q3')];
      expect(read(chat(messages))).toEqual([
        ['Q1', ''],
        ['Q2', 'A2'],
      ]);
    });

    it('dates both messages, and invents no date', () => {
      const bad = { ...say('a1', 'A1'), created_at: 'not a date' };
      const [pair] = ClaudeApiService.pairsFromApi(chat([say('u1', 'Q1'), bad]), toHtml);
      expect(pair!.question.timestamp).toEqual(new Date('2026-01-01T00:00:00Z'));
      expect(pair!.answer).not.toHaveProperty('timestamp');
    });

    it('keeps artifacts with the message that made them, also under one title', () => {
      const messages = [
        say('u1', 'Q1'),
        makeApiMessage('a1', 1, 'assistant', [
          artifactContent('Doc', 'first', 'one'),
          artifactContent('Doc', 'second', 'two'),
        ]),
        say('u2', 'Q2'),
        makeApiMessage('a2', 3, 'assistant', [artifactContent('Doc', 'third')]),
      ];
      const contents = ClaudeApiService.pairsFromApi(chat(messages), toHtml).map((pair) =>
        pair.answer.metadata?.artifacts?.map(({ content }) => content)
      );
      expect(contents).toEqual([['first', 'second'], ['third']]);
    });

    it('still reads the documented text field when it is filled', () => {
      const messages = ['u1', 'a1'].map((uuid) => ({
        ...say(uuid, 'from a block'),
        text: `text of ${uuid}`,
      }));
      expect(read(chat(messages))).toEqual([['text of u1', 'text of a1']]);
    });

    it('says when a response lacks the questions, or any answer', () => {
      expect(ClaudeApiService.isReadable(chat([say('u1', 'Q'), say('a1', 'A')]))).toBe(true);
      expect(ClaudeApiService.isReadable(chat([say('a1', 'A'), say('a2', 'A')]))).toBe(false);
      expect(ClaudeApiService.isReadable(chat([say('u1', 'Q')]))).toBe(false);
      expect(ClaudeApiService.isReadable(chat([]))).toBe(false);
    });
  });

  describe('pairsFromApi — pictures and pastes', () => {
    const ask = (message: Partial<ClaudeApiChatMessage>) =>
      ClaudeApiService.pairsFromApi(
        {
          uuid: 'conv-1',
          name: 'Test',
          created_at: '',
          updated_at: '',
          chat_messages: [
            { ...makeApiMessage('u1', 0, 'human'), ...message },
            makeApiMessage('a1', 1, 'assistant', [textBlock('A')]),
          ],
        },
        toHtml
      )[0]!.question;

    it('keeps uploaded pictures as pictures', () => {
      const question = ask({
        content: [textBlock('Look')],
        files: [
          {
            file_name: 'cat.png',
            file_kind: 'image',
            preview_url: '/api/org/files/f1/preview',
            preview_asset: { image_width: 40, image_height: 30 },
          },
        ],
      });
      expect(question.content).toBe('Look');
      expect(question.metadata?.images).toEqual([
        {
          src: 'https://claude.ai/api/org/files/f1/preview',
          alt: 'cat.png',
          width: 40,
          height: 30,
        },
      ]);
    });

    it('does not export a question that is one long paste as blank', () => {
      const attachments = [{ file_name: '', extracted_content: 'The pasted words' }];
      expect(ask({ attachments }).content).toBe('The pasted words');
    });
  });
});
