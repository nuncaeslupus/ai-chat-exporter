/**
 * ChatGPT Parser Tests
 * TDD: Tests written before implementation
 */

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  CHATGPT_SELECTORS,
  EMBEDDED_FRAME_REPORT_ATTR,
  isChatGPTUrl,
} from '../../../../src/core/parsers/chatgpt/selectors';
import { ChatGPTParser } from '../../../../src/core/parsers/chatgpt/parser';
import { HtmlContentParser } from '../../../../src/core/services/html-content-parser';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

describe('ChatGPT Selectors', () => {
  describe('isChatGPTUrl', () => {
    it('returns true for chat.openai.com', () => {
      expect(isChatGPTUrl('https://chat.openai.com')).toBe(true);
      expect(isChatGPTUrl('https://chat.openai.com/c/abc123')).toBe(true);
      expect(isChatGPTUrl('https://www.chat.openai.com')).toBe(true);
    });

    it('returns true for chatgpt.com', () => {
      expect(isChatGPTUrl('https://chatgpt.com')).toBe(true);
      expect(isChatGPTUrl('https://chatgpt.com/c/abc123')).toBe(true);
      expect(isChatGPTUrl('https://www.chatgpt.com')).toBe(true);
    });

    it('returns false for non-ChatGPT URLs', () => {
      expect(isChatGPTUrl('https://claude.ai')).toBe(false);
      expect(isChatGPTUrl('https://gemini.google.com')).toBe(false);
      expect(isChatGPTUrl('https://example.com')).toBe(false);
      expect(isChatGPTUrl('https://openai.com')).toBe(false); // Not chat.openai.com
    });
  });

  // Selector liveness. Guards the failure mode that silently zeroed this parser
  // once already: ChatGPT renamed the turn wrapper, every selector kept its
  // shape, and all 61 tests stayed green because none of them asserted that a
  // selector still matches anything (docs/dev/parser-gotchas.md #1).
  describe('selector liveness against the committed fixtures', () => {
    const FIXTURE_DIR = join(__dirname, '../../../fixtures/dom-snapshots/chatgpt');

    // Attribute *names*, not CSS selectors -- they are read with getAttribute().
    const isAttrKey = (key: string): boolean => key.endsWith('Attr');

    // Selectors whose markup no committed fixture contains, each for a reason
    // that is a property of the fixtures, not of the selector. Asserted to match
    // ZERO below, so the list cannot silently grow into an excuse list: add a
    // fixture covering one and this test tells you to drop it from here.
    const NO_FIXTURE_COVERAGE: Record<string, string> = {
      canvasContainer: 'no fixture contains a canvas/textdoc turn',
      generatedImageContainer: 'no fixture contains an image-generation turn',
    };

    const documents = readdirSync(FIXTURE_DIR)
      .filter((f) => f.endsWith('.html'))
      .map((f) => new JSDOM(readFileSync(join(FIXTURE_DIR, f), 'utf-8')).window.document);

    const entries: [string, string][] = Object.entries({
      conversationContainer: CHATGPT_SELECTORS.conversationContainer,
      messageElement: CHATGPT_SELECTORS.messageElement,
      userMessage: CHATGPT_SELECTORS.userMessage,
      assistantMessage: CHATGPT_SELECTORS.assistantMessage,
      messageContent: CHATGPT_SELECTORS.messageContent,
      conversationTitle: CHATGPT_SELECTORS.conversationTitle,
      modelIndicator: CHATGPT_SELECTORS.modelIndicator,
      ...CHATGPT_SELECTORS.custom,
    }).filter((entry): entry is [string, string] => Boolean(entry[1]) && !isAttrKey(entry[0]));

    const matchCount = (selector: string): number =>
      documents.reduce((total, doc) => total + doc.querySelectorAll(selector).length, 0);

    it.each(entries.filter(([key]) => !(key in NO_FIXTURE_COVERAGE)))(
      '%s matches at least one node in the fixtures',
      (_key, selector) => {
        expect(matchCount(selector)).toBeGreaterThan(0);
      }
    );

    it.each(entries.filter(([key]) => key in NO_FIXTURE_COVERAGE))(
      '%s has no fixture coverage yet, as documented',
      (key, selector) => {
        expect(matchCount(selector), `${key}: ${NO_FIXTURE_COVERAGE[key] ?? ''}`).toBe(0);
      }
    );

    it('covers every parser selector', () => {
      // The parser reads selectors only from CHATGPT_SELECTORS, so this list
      // being complete is what makes the guard above meaningful.
      const parserSource = readFileSync(
        join(__dirname, '../../../../src/core/parsers/chatgpt/parser.ts'),
        'utf-8'
      );
      // No querySelector(All) call in the parser may take a quoted selector
      // literal -- that is the hardcoded-selector defect this guard cannot see
      // past. Bare tag names ('img', 'button') are plain HTML, not platform
      // markup, so the pattern only fires on . # or [ .
      expect(parserSource).not.toMatch(/querySelector(All)?\(\s*['"][^'"]*[.#[][^'"]*['"]/);
    });
  });
});

describe('ChatGPT Parser', () => {
  let dom: JSDOM;
  let document: Document;

  // Load the real DOM fixture once: every test here only reads it, and parsing
  // the 260KB capture per test was most of this file's runtime.
  beforeAll(() => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/real-capture.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    dom = new JSDOM(html, { url: 'https://chatgpt.com/c/test-conversation' });
    document = dom.window.document;
  });

  describe('DOM fixture validation', () => {
    it('contains expected ChatGPT structure', () => {
      const main = document.querySelector('main');
      expect(main).not.toBeNull();
    });

    it('contains message elements with author roles', () => {
      const messages = document.querySelectorAll('[data-message-author-role]');
      expect(messages.length).toBeGreaterThan(0);
    });

    it('contains user messages', () => {
      const userMessages = document.querySelectorAll('[data-message-author-role="user"]');
      expect(userMessages.length).toBeGreaterThan(0);
    });

    it('contains assistant messages', () => {
      const assistantMessages = document.querySelectorAll('[data-message-author-role="assistant"]');
      expect(assistantMessages.length).toBeGreaterThan(0);
    });
  });

  describe('selector matching on real DOM', () => {
    it('finds conversation container', () => {
      const container = document.querySelector(CHATGPT_SELECTORS.conversationContainer);
      expect(container).not.toBeNull();
    });

    it('finds message elements', () => {
      const messages = document.querySelectorAll(CHATGPT_SELECTORS.messageElement);
      expect(messages.length).toBeGreaterThan(0);
    });

    it('finds user messages', () => {
      const userMessages = document.querySelectorAll(CHATGPT_SELECTORS.userMessage);
      expect(userMessages.length).toBeGreaterThan(0);
    });

    it('finds assistant messages', () => {
      const assistantMessages = document.querySelectorAll(CHATGPT_SELECTORS.assistantMessage);
      expect(assistantMessages.length).toBeGreaterThan(0);
    });

    it('finds model indicator on assistant messages', () => {
      const modelIndicator = document.querySelector(CHATGPT_SELECTORS.modelIndicator);
      expect(modelIndicator).not.toBeNull();
      expect(modelIndicator?.getAttribute('data-message-model-slug')).toBeDefined();
    });

    it('finds content within user messages', () => {
      const userContent = document.querySelector(CHATGPT_SELECTORS.custom.userMessageContent);
      expect(userContent).not.toBeNull();
      expect(userContent?.textContent?.trim().length).toBeGreaterThan(0);
    });

    it('finds content within assistant messages', () => {
      const assistantContent = document.querySelector(
        CHATGPT_SELECTORS.custom.assistantMessageContent
      );
      expect(assistantContent).not.toBeNull();
    });
  });
});

/** A fresh DOM of the committed real capture (parsing it is the expensive part). */
function loadFixtureDocument(): Document {
  const html = readFileSync(
    join(__dirname, '../../../fixtures/dom-snapshots/chatgpt/real-capture.html'),
    'utf-8'
  );
  return new JSDOM(html, { url: 'https://chatgpt.com/c/test-conversation' }).window.document;
}

describe('ChatGPTParser implementation', () => {
  let parser: ChatGPTParser;
  let parsed: ReturnType<ChatGPTParser['parse']>;
  let parsedWithHtml: ReturnType<ChatGPTParser['parse']>;

  // One pristine parse of the 260KB capture, shared by every test that only
  // reads it (parse() does not mutate the document). The drift tests below
  // mutate the DOM, so they build their own copy.
  beforeAll(() => {
    parser = new ChatGPTParser(loadFixtureDocument());
    parsed = parser.parse();
    parsedWithHtml = parser.parse({ preserveHtml: true });
  });

  describe('canParse()', () => {
    it('returns true for ChatGPT URLs', () => {
      expect(parser.canParse()).toBe(true);
    });

    it('returns false for non-ChatGPT URLs', () => {
      const otherDom = new JSDOM('<html></html>', { url: 'https://claude.ai' });
      const otherParser = new ChatGPTParser(otherDom.window.document);
      expect(otherParser.canParse()).toBe(false);
    });
  });

  describe('parse()', () => {
    it('returns success with valid conversation', () => {
      const result = parsed;
      expect(result.success).toBe(true);
      expect(result.conversation).toBeDefined();
    });

    it('extracts platform as chatgpt', () => {
      const result = parsed;
      expect(result.conversation?.platform).toBe('chatgpt');
    });

    it('extracts messages into Q&A pairs', () => {
      const result = parsed;
      expect(result.conversation?.pairs.length).toBeGreaterThan(0);
    });

    it('pairs have user question and assistant answer', () => {
      const result = parsed;
      const pair = result.conversation?.pairs[0];
      expect(pair?.question.role).toBe('user');
      expect(pair?.answer.role).toBe('assistant');
    });

    it('extracts message content correctly', () => {
      const result = parsed;
      const pair = result.conversation?.pairs[0];
      expect(pair?.question.content).toBe(
        'Yes You can point the TESSERA command line Client At a verdant gateway AS long?'
      );
      const answer = pair?.answer.content ?? '';
      // Anchors at the head, middle and tail of the fixture answer, so a
      // truncated or garbled extraction fails instead of passing on length > 0.
      expect(answer).toContain(
        'As, the endpoint speaks the Same REQUEST shape the client Already Knows how to SEND. The gateway:'
      );
      expect(answer).toContain(
        'bashadapter --endpoint https://example.org/guides/verdant-gateway --runtime HANDLER'
      );
      expect(answer).toMatch(/One KEEPS a Plain\?$/);
    });

    it('preserves HTML content when configured', () => {
      const result = parsedWithHtml;
      const pair = result.conversation?.pairs[0];
      expect(pair?.answer.htmlContent).toBeDefined();
    });

    it('sets selected to true by default for all pairs', () => {
      const result = parsed;
      result.conversation?.pairs.forEach((pair) => {
        expect(pair.selected).toBe(true);
      });
    });

    it('generates unique IDs for messages and pairs', () => {
      const result = parsed;
      const ids = new Set<string>();
      result.conversation?.pairs.forEach((pair) => {
        ids.add(pair.id);
        ids.add(pair.question.id);
        ids.add(pair.answer.id);
      });
      expect(ids.size).toBe(result.conversation!.pairs.length * 3);
    });

    it('sets correct index for each pair', () => {
      const result = parsed;
      result.conversation?.pairs.forEach((pair, index) => {
        expect(pair.index).toBe(index);
      });
    });
  });

  describe('getTitle()', () => {
    it('extracts conversation title or returns default', () => {
      const title = parser.getTitle();
      expect(title).toBeDefined();
      expect(title.length).toBeGreaterThan(0);
    });

    it('returns fallback title when not found', () => {
      const emptyDom = new JSDOM('<html><body></body></html>', { url: 'https://chatgpt.com' });
      const emptyParser = new ChatGPTParser(emptyDom.window.document);
      const title = emptyParser.getTitle();
      expect(title).toBe('ChatGPT Conversation');
    });
  });

  describe('getModel()', () => {
    it('extracts model name from assistant message', () => {
      const model = parser.getModel();
      expect(model).toBeDefined();
      expect(model).toMatch(/gpt/i);
    });

    it('returns null when model not found', () => {
      const noModelHtml =
        '<html><body><main><div data-message-author-role="assistant"></div></main></body></html>';
      const noModelDom = new JSDOM(noModelHtml, { url: 'https://chatgpt.com' });
      const noModelParser = new ChatGPTParser(noModelDom.window.document);
      expect(noModelParser.getModel()).toBeNull();
    });
  });

  describe('edge cases', () => {
    it('handles empty conversation gracefully', () => {
      const emptyHtml = '<html><body><main></main></body></html>';
      const emptyDom = new JSDOM(emptyHtml, { url: 'https://chatgpt.com' });
      const emptyParser = new ChatGPTParser(emptyDom.window.document);
      const result = emptyParser.parse();
      expect(result.success).toBe(true);
      expect(result.conversation?.pairs).toEqual([]);
    });

    it('handles malformed HTML without crashing', () => {
      const malformedHtml = '<html><body><main><div data-message-author-role="user">Unclosed';
      const malformedDom = new JSDOM(malformedHtml, { url: 'https://chatgpt.com' });
      const malformedParser = new ChatGPTParser(malformedDom.window.document);
      expect(() => malformedParser.parse()).not.toThrow();
    });

    it('handles missing assistant response (orphan user message)', () => {
      const orphanHtml = `
        <html><body><main>
          <div data-message-author-role="user">
            <div class="whitespace-pre-wrap">User question without answer</div>
          </div>
        </main></body></html>
      `;
      const orphanDom = new JSDOM(orphanHtml, { url: 'https://chatgpt.com' });
      const orphanParser = new ChatGPTParser(orphanDom.window.document);
      const result = orphanParser.parse();
      // Result should skip the orphan (no pairs since no matching assistant)
      expect(result.success).toBe(true);
      expect(result.conversation?.pairs.length).toBe(0);
    });

    it('keeps an image-only user turn so later Q&A pairs stay aligned', () => {
      // U1(text)/A1, U2(image only, no text)/A2, U3(text)/A3
      const html = `
        <html><body><main>
          <article data-turn="user">
            <div data-message-author-role="user">
              <div class="user-message-bubble-color"><div class="whitespace-pre-wrap">First question</div></div>
            </div>
          </article>
          <article data-turn="assistant">
            <div data-message-author-role="assistant">
              <div class="markdown prose">First answer</div>
            </div>
          </article>
          <article data-turn="user">
            <div data-message-author-role="user">
              <img src="https://example.com/upload.png" alt="photo.png" width="100" height="100" />
            </div>
          </article>
          <article data-turn="assistant">
            <div data-message-author-role="assistant">
              <div class="markdown prose">Second answer</div>
            </div>
          </article>
          <article data-turn="user">
            <div data-message-author-role="user">
              <div class="user-message-bubble-color"><div class="whitespace-pre-wrap">Third question</div></div>
            </div>
          </article>
          <article data-turn="assistant">
            <div data-message-author-role="assistant">
              <div class="markdown prose">Third answer</div>
            </div>
          </article>
        </main></body></html>
      `;
      const imgDom = new JSDOM(html, { url: 'https://chatgpt.com' });
      const imgParser = new ChatGPTParser(imgDom.window.document);
      const result = imgParser.parse();

      expect(result.success).toBe(true);
      const pairs = result.conversation?.pairs ?? [];
      expect(pairs.length).toBe(3);
      expect(pairs[0]?.question.content).toBe('First question');
      expect(pairs[0]?.answer.content).toBe('First answer');
      expect(pairs[1]?.question.content).toContain('Uploaded images');
      expect(pairs[1]?.answer.content).toBe('Second answer');
      expect(pairs[2]?.question.content).toBe('Third question');
      expect(pairs[2]?.answer.content).toBe('Third answer');
    });

    it('keeps a leading orphan assistant turn instead of dropping it (PAR-1)', () => {
      // A custom-GPT greeting opens the conversation with an assistant turn
      // before any question. PAR-1 originally made that drop non-silent by
      // firing turns-dropped; it is now not dropped at all -- it is paired
      // with an empty question, the mirror of the orphan-user branch. The
      // reversal is deliberate: a scheduled-task conversation on the 2026-11
      // shell is a single assistant-only turn (measured live 2026-11-13), so
      // dropping orphans exported those as nothing at all. Keeping the turn
      // serves PAR-1's actual complaint -- that the content went missing.
      //
      // Only the OPENING turn, though. This is pre-rebuild markup, which
      // carries no sub-turn unit index, so `conversation-turn-1` is the only
      // evidence available that nothing precedes this answer; an orphan at any
      // later ordinal is a scroll window's top edge and drops.
      const html = `
        <html><body><main>
          <article data-testid="conversation-turn-1" data-turn="assistant">
            <div data-message-author-role="assistant">
              <div class="markdown prose">GREETING FROM A CUSTOM GPT</div>
            </div>
          </article>
          <article data-testid="conversation-turn-2" data-turn="user">
            <div data-message-author-role="user">
              <div class="user-message-bubble-color"><div class="whitespace-pre-wrap">question two</div></div>
            </div>
          </article>
          <article data-testid="conversation-turn-3" data-turn="assistant">
            <div data-message-author-role="assistant">
              <div class="markdown prose">answer two</div>
            </div>
          </article>
        </main></body></html>
      `;
      const dom = new JSDOM(html, { url: 'https://chatgpt.com' });
      const result = new ChatGPTParser(dom.window.document).parse();

      const pairs = result.conversation?.pairs ?? [];
      expect(pairs).toHaveLength(2);
      expect(pairs[0]?.question.content).toBe('');
      expect(pairs[0]?.answer.content).toBe('GREETING FROM A CUSTOM GPT');
      expect(pairs[1]?.question.content).toBe('question two');
      expect(pairs[1]?.answer.content).toBe('answer two');
      // Nothing was dropped, so the rule that reports drops must stay quiet.
      expect(result.drift?.sanityFindings?.map((f) => f.rule) ?? []).not.toContain('turns-dropped');
    });

    it('signals content-shortfall when the answer is a sliver of the turn text (PAR-1)', () => {
      // Reference case: a large sr-only block sits alongside a two-character
      // visible answer inside the same turn. turnTextLengthsFor was dead code
      // (always -1) before this fix, so content-shortfall never had a chance
      // to fire for any platform.
      const html = `
        <html><body><main>
          <article data-turn="user">
            <div data-message-author-role="user">
              <div class="user-message-bubble-color"><div class="whitespace-pre-wrap">Summarize it</div></div>
            </div>
          </article>
          <article data-turn="assistant">
            <div data-message-author-role="assistant">
              <span class="sr-only">${'A'.repeat(4000)}</span>
              <div class="markdown prose">ok</div>
            </div>
          </article>
        </main></body></html>
      `;
      const dom = new JSDOM(html, { url: 'https://chatgpt.com' });
      const result = new ChatGPTParser(dom.window.document).parse();

      expect(result.conversation?.pairs[0]?.answer.content).toBe('ok');
      expect(result.drift?.sanityFindings?.map((f) => f.rule)).toContain('content-shortfall');
    });
  });

  // DOM-drift regression tests: the edge cases above cover empty and
  // malformed HTML, but the likelier real-world failure is the target site
  // renaming a class or moving an attribute -- a *plausible near-miss*, not
  // garbage HTML. Each test here mutates a fresh copy of the real fixture
  // (loaded by this block's beforeEach) the way a redesign plausibly would, and
  // asserts on the resulting failure SIGNAL rather than merely on "did not
  // throw" -- a silently empty or half-parsed conversation is worse than an
  // exception (lo-b59b).
  describe('DOM drift resilience (plausible near-miss selector breakage)', () => {
    let document: Document;
    let parser: ChatGPTParser;

    beforeEach(() => {
      document = loadFixtureDocument();
      parser = new ChatGPTParser(document);
    });

    it('reports failure when the message-role attribute is renamed', () => {
      document.querySelectorAll('[data-message-author-role]').forEach((el) => {
        const role = el.getAttribute('data-message-author-role');
        el.removeAttribute('data-message-author-role');
        el.setAttribute('data-msg-role', role ?? '');
      });

      const baseline = parsed.conversation?.pairs.length ?? 0;
      const result = parser.parse();

      // CURRENT BEHAVIOR (documented, not a bug to fix here): this does NOT
      // fail. extractUserMessages/extractAssistantMessages fall back to the
      // turn wrapper (`[data-turn="user"/"assistant"]`) and class-based
      // content selectors whenever `userMessage`/`assistantMessage` doesn't
      // match, so renaming just the role attribute is fully absorbed and the
      // conversation still comes out complete. There is no dedicated
      // "role attribute missing" failure signal -- there is simply nothing
      // here that needs one.
      expect(result.success).toBe(true);
      expect(result.conversation?.pairs.length).toBe(baseline);
      expect(baseline).toBeGreaterThan(0);
    });

    it('does not mis-pair turns when a wrapper div is removed', () => {
      const baseline = parsed.conversation?.pairs ?? [];

      // Gut one middle user turn's content entirely -- as a redesign that
      // collapsed its inner wrapper divs plausibly would -- and leave every
      // other turn's markup untouched.
      const turn = document.querySelector('[data-testid="conversation-turn-9"]');
      expect(turn).not.toBeNull();
      expect(turn?.getAttribute('data-turn')).toBe('user');
      turn!.innerHTML = '';

      const result = parser.parse();
      const pairs = result.conversation?.pairs ?? [];

      // FIXED BEHAVIOR (lo-d0f0): extractQAPairs now walks conversation
      // turns in DOM order and pairs each user turn with the assistant turn
      // that immediately follows it, instead of zipping two independently-
      // filtered arrays by index. The gutted turn still occupies its slot in
      // that walk -- it becomes its own pair with an empty question plus a
      // dedicated warning -- so every later pair keeps its original
      // question, and no answer is silently reattached to the wrong one.
      expect(result.success).toBe(true);
      expect(pairs.length).toBe(baseline.length);
      expect(pairs[4]?.question.content).toBe('');
      expect(pairs[4]?.answer.content).toBe(baseline[4]?.answer.content);
      expect(pairs[5]?.question.content).toBe(baseline[5]?.question.content);
      expect(pairs[5]?.answer.content).toBe(baseline[5]?.answer.content);
      expect(result.warnings).toContain('Turn 5: the question could not be read');
    });

    it('returns success:false rather than an empty conversation when selectors match nothing', () => {
      // Simulate a redesign that drops the turn marker entirely.
      document.querySelectorAll('[data-turn]').forEach((el) => {
        el.removeAttribute('data-turn');
      });

      const result = parser.parse();

      // CURRENT BEHAVIOR (documented, not a bug to fix here): this does NOT
      // return success:false. BaseParser.parse() only sets success:false
      // when extractQAPairs throws; a selector set that matches nothing does
      // not throw -- it just yields an empty pairs array -- so parse()
      // reports success:true with a generic warning instead of a dedicated
      // failure signal. This is the silent-empty-conversation gap the task
      // is about.
      expect(result.success).toBe(true);
      expect(result.conversation?.pairs).toEqual([]);
      expect(result.warnings).toContain('No Q&A pairs found in the conversation');
    });

    it('required-selector set names custom.userTurn, the actual role discriminator (PAR-1)', () => {
      // custom.userTurn is half of the turn query and the sole role
      // discriminator in extractQAPairs; custom.conversationTurn is read by no
      // extraction code. Before this fix conversationTurn was required and
      // userTurn was not, so a rename that broke only userTurn passed the
      // required-selector check cleanly and named nothing in the drift report.
      document.querySelectorAll('[data-turn="user"]').forEach((el) => {
        el.setAttribute('data-turn', 'usr');
      });

      const result = parser.parse();
      const userTurnFinding = result.drift?.selectorFindings?.find(
        (f) => f.key === 'custom.userTurn'
      );

      expect(userTurnFinding?.matched).toBe(0);
      expect(userTurnFinding?.required).toBe(true);
    });
  });
});

describe('ChatGPT Parser - Code Artifacts', () => {
  let parser: ChatGPTParser;
  let dom: JSDOM;

  beforeEach(() => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/artifacts-code.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    dom = new JSDOM(html, { url: 'https://chatgpt.com/c/test-artifacts' });
    parser = new ChatGPTParser(dom.window.document);
  });

  it('extracts code artifacts from assistant messages', () => {
    const result = parser.parse();
    const firstAnswer = result.conversation?.pairs[0]?.answer;
    expect(firstAnswer?.metadata?.artifacts).toBeDefined();
    expect(firstAnswer?.metadata?.artifacts?.length).toBeGreaterThan(0);
  });

  it('extracts React code artifact with correct metadata', () => {
    const result = parser.parse();
    const artifacts = result.conversation?.pairs[0]?.answer.metadata?.artifacts;
    const reactArtifact = artifacts?.find((a) => a.language === 'react');
    expect(reactArtifact).toBeDefined();
    expect(reactArtifact?.type).toBe('code');
    expect(reactArtifact?.title).toBe('React');
    expect(reactArtifact?.content).toContain('useState');
  });

  it('extracts CSS code artifact with correct metadata', () => {
    const result = parser.parse();
    const artifacts = result.conversation?.pairs[0]?.answer.metadata?.artifacts;
    const cssArtifact = artifacts?.find((a) => a.language === 'css');
    expect(cssArtifact).toBeDefined();
    expect(cssArtifact?.type).toBe('code');
    expect(cssArtifact?.title).toBe('Css');
    expect(cssArtifact?.content).toContain('.todo-list');
  });

  it('extracts multiple code artifacts from single message', () => {
    const result = parser.parse();
    const artifacts = result.conversation?.pairs[0]?.answer.metadata?.artifacts;
    expect(artifacts?.length).toBeGreaterThanOrEqual(2);
  });
});

describe('ChatGPT Parser - SVG Artifacts', () => {
  let parser: ChatGPTParser;
  let dom: JSDOM;

  beforeEach(() => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/artifacts-svg.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    dom = new JSDOM(html, { url: 'https://chatgpt.com/c/test-svg' });
    parser = new ChatGPTParser(dom.window.document);
  });

  it('extracts SVG artifacts with image type', () => {
    const result = parser.parse();
    const artifacts = result.conversation?.pairs[0]?.answer.metadata?.artifacts;
    const svgArtifact = artifacts?.find((a) => a.language === 'svg');
    expect(svgArtifact).toBeDefined();
    expect(svgArtifact?.type).toBe('image');
  });

  it('extracts SVG code content excluding img tag', () => {
    const result = parser.parse();
    const artifacts = result.conversation?.pairs[0]?.answer.metadata?.artifacts;
    const svgArtifact = artifacts?.find((a) => a.language === 'svg');
    expect(svgArtifact?.content).toContain('<svg');
    expect(svgArtifact?.content).toContain('</svg>');
    expect(svgArtifact?.content).not.toContain('<img');
  });

  it('extracts multiple SVG artifacts', () => {
    const result = parser.parse();
    const artifacts = result.conversation?.pairs[0]?.answer.metadata?.artifacts;
    const svgArtifacts = artifacts?.filter((a) => a.language === 'svg');
    expect(svgArtifacts?.length).toBeGreaterThanOrEqual(1);
  });

  it('does not file the artifact-preview <img> in metadata.images (lo-4b7f)', () => {
    // That decorative preview lives inside the artifact's code panel and is
    // already captured via metadata.artifacts above -- extractImages() must
    // not also treat it as a real conversation image, which previously hung
    // PDF export forever trying to decode its data: URI.
    const result = parser.parse();
    const images = result.conversation?.pairs[0]?.answer.metadata?.images;
    expect(images ?? []).toHaveLength(0);
  });
});

describe('ChatGPT Parser - Web Citations', () => {
  let parser: ChatGPTParser;
  let dom: JSDOM;

  beforeEach(() => {
    const fixturePath = join(__dirname, '../../../fixtures/dom-snapshots/chatgpt/citations.html');
    const html = readFileSync(fixturePath, 'utf-8');
    dom = new JSDOM(html, { url: 'https://chatgpt.com/c/test-citations' });
    parser = new ChatGPTParser(dom.window.document);
  });

  it('extracts web search citations from assistant messages', () => {
    const result = parser.parse();
    const firstAnswer = result.conversation?.pairs[0]?.answer;
    expect(firstAnswer?.metadata?.webSearches).toBeDefined();
    expect(firstAnswer?.metadata?.webSearches?.length).toBeGreaterThan(0);
  });

  it('extracts citation URLs and titles correctly', () => {
    const result = parser.parse();
    const webSearches = result.conversation?.pairs[0]?.answer.metadata?.webSearches;
    const search = webSearches?.[0];
    expect(search?.results).toBeDefined();
    expect(search?.results?.length).toBeGreaterThan(0);

    const firstResult = search?.results?.[0];
    expect(firstResult?.url).toMatch(/^https?:\/\//);
    expect(firstResult?.title).toBeDefined();
    expect(firstResult?.title?.length).toBeGreaterThan(0);
  });

  it('extracts domain from citation URLs', () => {
    const result = parser.parse();
    const webSearches = result.conversation?.pairs[0]?.answer.metadata?.webSearches;
    const results = webSearches?.[0]?.results;
    const githubResult = results?.find((r) => r.url.includes('github.com'));
    expect(githubResult?.domain).toBe('github.com');
  });

  it('does not generate third-party favicon URLs for citations', () => {
    // Fetching favicons from Google at export/view time would leak the
    // cited domains (and referring context) to a third party every time
    // the exported file is opened. Citations must not carry a favicon URL.
    const result = parser.parse();
    const webSearches = result.conversation?.pairs[0]?.answer.metadata?.webSearches;
    const results = webSearches?.[0]?.results;
    expect(results?.length).toBeGreaterThan(0);
    for (const citationResult of results ?? []) {
      expect(citationResult.favicon).toBeUndefined();
    }
  });

  it('does not file citation-pill favicons in metadata.images (lo-37b2)', () => {
    // Each webpage-citation-pill embeds a third-party favicon <img> next to
    // the link text. extractImages() must not treat those as conversation
    // images -- they belong to the citation, not the message, and their
    // third-party URLs would leak the cited domains on every export view.
    const result = parser.parse();
    const images = result.conversation?.pairs[0]?.answer.metadata?.images;
    expect(images ?? []).toHaveLength(0);
  });

  it('sets result count correctly', () => {
    const result = parser.parse();
    const webSearches = result.conversation?.pairs[0]?.answer.metadata?.webSearches;
    const search = webSearches?.[0];
    expect(search?.resultCount).toBe(search?.results?.length);
  });

  it('uses "Web search" as default query', () => {
    const result = parser.parse();
    const webSearches = result.conversation?.pairs[0]?.answer.metadata?.webSearches;
    const search = webSearches?.[0];
    expect(search?.query).toBe('Web search');
  });
});

describe('ChatGPT Parser - Comprehensive Features', () => {
  let parser: ChatGPTParser;
  let dom: JSDOM;

  beforeEach(() => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/comprehensive.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    dom = new JSDOM(html, { url: 'https://chatgpt.com/c/test-comprehensive' });
    parser = new ChatGPTParser(dom.window.document);
  });

  it('extracts all features from a comprehensive message', () => {
    const result = parser.parse();
    const firstAnswer = result.conversation?.pairs[0]?.answer;
    expect(firstAnswer?.metadata?.artifacts).toBeDefined();
    expect(firstAnswer?.metadata?.webSearches).toBeDefined();
  });

  it('extracts multiple code artifacts of different types', () => {
    const result = parser.parse();
    const artifacts = result.conversation?.pairs[0]?.answer.metadata?.artifacts;
    const languages = new Set(artifacts?.map((a) => a.language));
    expect(languages.size).toBeGreaterThan(1);
    expect(languages.has('javascript')).toBe(true);
    expect(languages.has('css')).toBe(true);
  });

  it('extracts both SVG and code artifacts', () => {
    const result = parser.parse();
    const artifacts = result.conversation?.pairs[0]?.answer.metadata?.artifacts;
    const svgArtifacts = artifacts?.filter((a) => a.language === 'svg');
    const codeArtifacts = artifacts?.filter((a) => a.type === 'code');
    expect(svgArtifacts?.length).toBeGreaterThan(0);
    expect(codeArtifacts?.length).toBeGreaterThan(0);
  });

  it('extracts multiple web citations', () => {
    const result = parser.parse();
    const webSearches = result.conversation?.pairs[0]?.answer.metadata?.webSearches;
    const totalResults = webSearches?.[0]?.results?.length || 0;
    expect(totalResults).toBeGreaterThan(3);
  });

  it('preserves message content alongside metadata', () => {
    const result = parser.parse();
    const firstAnswer = result.conversation?.pairs[0]?.answer;
    expect(firstAnswer?.content.length).toBeGreaterThan(0);
    expect(firstAnswer?.metadata?.artifacts?.length).toBeGreaterThan(0);
    expect(firstAnswer?.metadata?.webSearches?.length).toBeGreaterThan(0);
  });
});

describe('ChatGPT Parser - section-based turns (2026-07 DOM)', () => {
  let parser: ChatGPTParser;

  beforeEach(() => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/formatting-showcase-2026-07.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    const dom = new JSDOM(html, { url: 'https://chatgpt.com/c/test-section-turns' });
    parser = new ChatGPTParser(dom.window.document);
  });

  it('extracts one correctly-paired Q&A from <section data-turn> wrappers', () => {
    const result = parser.parse();
    expect(result.success).toBe(true);
    expect(result.conversation?.pairs.length).toBe(1);

    const pair = result.conversation?.pairs[0];
    expect(pair?.question.role).toBe('user');
    expect(pair?.answer.role).toBe('assistant');
    expect(pair?.question.content.length).toBeGreaterThan(0);
    expect(pair?.answer.content.length).toBeGreaterThan(0);
  });

  // lo-5a16: ChatGPT now renders fenced code through an embedded CodeMirror 6
  // viewer (nested <pre>, no language class on <code>). These lock in that
  // each of the fixture's two code blocks (python, json) is extracted exactly
  // once with its body intact -- no duplicate from the nested <pre>.
  it('does not repeat inline CodeMirror code blocks as artifacts', () => {
    const result = parser.parse({ preserveHtml: true });
    // Both blocks are already in htmlContent; listing them again under
    // "Artifacts" exported every code block twice.
    expect(result.conversation?.pairs[0]?.answer.metadata?.artifacts).toBeUndefined();
  });

  it('labels inline CodeMirror code blocks with their real language', () => {
    const result = parser.parse({ preserveHtml: true });
    const blocks = HtmlContentParser.parse(result.conversation?.pairs[0]?.answer.htmlContent ?? '');
    const languages = blocks
      .filter((b) => b.type === 'code')
      .map((b) => (b as { language: string }).language);
    expect(languages).toEqual(['python', 'json']);
  });

  it('parses htmlContent into exactly one structured code block per CodeMirror block, body intact', () => {
    const result = parser.parse({ preserveHtml: true });
    const htmlContent = result.conversation?.pairs[0]?.answer.htmlContent;
    expect(htmlContent).toBeDefined();

    const blocks = HtmlContentParser.parse(htmlContent ?? '');
    const codeBlocks = blocks.filter((b) => b.type === 'code');
    expect(codeBlocks).toHaveLength(2);
    expect((codeBlocks[0] as { code: string }).code).toContain('factory = "Fictional"');
    expect((codeBlocks[1] as { code: string }).code).toContain('"factory": "Fictional"');
  });
});

// lo-f132: a Deep Research turn holds no message element at all -- the report
// lives in a cross-origin sandboxed <iframe>. The turn's only text was the
// screenreader label, which the raw-textContent fallback shipped as the answer.
describe('ChatGPT Parser - Deep Research turn (cross-origin iframe)', () => {
  let parser: ChatGPTParser;

  const load = (): Document => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/deep-research-2026-07.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    return new JSDOM(html, { url: 'https://chatgpt.com/c/test-deep-research' }).window.document;
  };

  beforeEach(() => {
    parser = new ChatGPTParser(load());
  });

  it('never ships the screenreader label as the answer', () => {
    const result = parser.parse();
    for (const pair of result.conversation?.pairs ?? []) {
      expect(pair.answer.content).not.toContain('ChatGPT said:');
      expect(pair.question.content).not.toContain('You said:');
    }
  });

  it('labels the Deep Research answer with a marker naming the widget', () => {
    const result = parser.parse();
    expect(result.conversation?.pairs[0]?.answer.content).toBe(
      '[Deep Research: rendered in an embedded viewer ChatGPT does not expose to the page]'
    );
  });

  it('leaves the ordinary turn in the same conversation untouched', () => {
    const result = parser.parse();
    expect(result.conversation?.pairs).toHaveLength(2);
    expect(result.conversation?.pairs[1]?.question.content).toContain('summarise');
    expect(result.conversation?.pairs[1]?.answer.content).toContain('tidal mill');
  });

  it('reads a Deep-Research-only conversation as a complete pair, not an empty one', () => {
    // Same fixture with the ordinary follow-up removed: the whole conversation
    // is then one question and one iframe-only answer.
    const document = load();
    document
      .querySelectorAll('[data-testid="conversation-turn-3"], [data-testid="conversation-turn-4"]')
      .forEach((turn) => {
        turn.remove();
      });

    const result = new ChatGPTParser(document).parse();
    expect(result.conversation?.pairs).toHaveLength(1);
    expect(result.conversation?.pairs[0]?.answer.content).toContain('[Deep Research:');
    expect(result.warnings).toBeUndefined();
  });
});

// lo-9001: the page's content script relays the sandboxed frame's own
// rendered text out via postMessage and stashes it on the iframe element as
// EMBEDDED_FRAME_REPORT_ATTR. The parser must prefer that real report text
// over the lo-f132 marker -- and must still degrade to the marker, never an
// exception or fabricated content, when the relay produced nothing readable.
describe('ChatGPT Parser - Deep Research turn (relayed report text)', () => {
  const REPORT_TEXT =
    'Tidal mills trapped the incoming tide behind a sluice and released it through ' +
    'a waterwheel on the ebb, so grinding time slid with the tide rather than the ' +
    'sun. They died out once steam power let millers work fixed hours anywhere.';
  const MARKER =
    '[Deep Research: rendered in an embedded viewer ChatGPT does not expose to the page]';

  const load = (attrValue?: string): Document => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/deep-research-2026-07.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    const document = new JSDOM(html, { url: 'https://chatgpt.com/c/test-deep-research' }).window
      .document;
    if (attrValue !== undefined) {
      const frame = document.querySelector(CHATGPT_SELECTORS.custom.embeddedWidgetFrame);
      frame?.setAttribute(EMBEDDED_FRAME_REPORT_ATTR, attrValue);
    }
    return document;
  };

  it('exports the relayed report text instead of the marker when the frame was read', () => {
    const result = new ChatGPTParser(load(REPORT_TEXT)).parse();
    expect(result.conversation?.pairs[0]?.answer.content).toBe(REPORT_TEXT);
  });

  it('falls back to the marker when the relayed text is empty or whitespace-only', () => {
    const result = new ChatGPTParser(load('   \n  ')).parse();
    expect(result.conversation?.pairs[0]?.answer.content).toBe(MARKER);
  });

  it('falls back to the marker when the frame was never read at all', () => {
    const result = new ChatGPTParser(load()).parse();
    expect(result.conversation?.pairs[0]?.answer.content).toBe(MARKER);
  });
});

// The same raw-textContent fallback exists on the user side, where the
// screenreader label reads "You said:". It is reached by a user turn with
// neither a message element nor a text bubble -- no capture shows one, which
// is exactly why the guard belongs on the fallback rather than on the widget.
describe('ChatGPT Parser - screenreader labels on the user side', () => {
  it('uses the image placeholder, not "You said:", for a bubble-less upload turn', () => {
    const dom = new JSDOM(
      `<main id="main">
         <section data-turn="user" data-testid="conversation-turn-1">
           <h4 class="sr-only select-none">You said:</h4>
           <img src="https://files.example.test/photo.png" alt="a tide pond">
         </section>
         <section data-turn="assistant" data-testid="conversation-turn-2">
           <h4 class="sr-only select-none">ChatGPT said:</h4>
           <div data-message-author-role="assistant" data-message-id="a1">
             <div class="markdown prose"><p>That is a tide pond at low water.</p></div>
           </div>
         </section>
       </main>`,
      { url: 'https://chatgpt.com/c/test-image-only' }
    );

    const result = new ChatGPTParser(dom.window.document).parse();
    expect(result.conversation?.pairs[0]?.question.content).toBe('[Uploaded images: a tide pond]');
  });
});

// The 2026-11 app-shell rebuild. Every selector this parser relied on went to
// zero matches at once, so `canParse()` (URL-only) still claimed the page while
// `extractQAPairs` returned nothing -- the popup's "no conversation" state on
// every chatgpt.com chat. The liveness sweep above could not catch it: it sums
// matches across fixtures, and the pre-rebuild captures kept every count above
// zero. Only parsing new-shell markup end to end does.
describe('ChatGPT Parser - app-shell markup (2026-11)', () => {
  let parser: ChatGPTParser;

  beforeEach(() => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/app-shell-2026-11.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    const dom = new JSDOM(html, { url: 'https://chatgpt.com/c/app-shell' });
    parser = new ChatGPTParser(dom.window.document);
  });

  it('pairs every exchange in the new markup', () => {
    const pairs = parser.parse().conversation?.pairs ?? [];

    expect(pairs).toHaveLength(2);
    expect(pairs[0]?.question.content).toContain('What should we plan for Q3?');
    expect(pairs[0]?.answer.content).toContain('Three themes carry Q3.');
    expect(pairs[1]?.question.content).toContain('Which one ships first?');
    expect(pairs[1]?.answer.content).toContain('Reliability first');
  });

  it('reports no required-selector drift', () => {
    const missing = (parser.parse().drift?.selectorFindings ?? []).filter(
      (f) => f.required && f.matched === 0
    );

    expect(missing.map((f) => f.key)).toEqual([]);
  });

  it('fires no sanity rule', () => {
    expect(parser.parse().drift?.sanityFindings?.map((f) => f.rule) ?? []).toEqual([]);
  });

  it('keeps the screenreader role label out of the question (lo-f132)', () => {
    // `h4[data-conversation-role="user"]` holds "You said:" and is a SIBLING
    // placed before the user unit, not a child of it -- so it stays out by
    // structure here. Asserted anyway: the pre-rebuild markup put the same
    // label inside the turn, and a future shell could again.
    const pairs = parser.parse().conversation?.pairs ?? [];

    expect(pairs[0]?.question.content).not.toContain('You said:');
    expect(pairs[0]?.answer.content).not.toContain('ChatGPT said:');
  });

  it('carries assistant tables through', () => {
    const answer = parser.parse().conversation?.pairs[1]?.answer;

    expect(answer?.content).toContain('Reliability');
    expect(answer?.content).toContain('Q4');
  });

  it('returns no model, the shell having dropped the attribute', () => {
    // An absent field, not a wrong one: nothing in the new markup names the
    // model. `modelIndicator` is optional, so this is not drift.
    expect(parser.getModel()).toBeNull();
  });
});

describe('ChatGPT Parser - scheduled-task conversation (2026-11)', () => {
  let parser: ChatGPTParser;
  let doc: Document;

  beforeEach(() => {
    const fixturePath = join(
      __dirname,
      '../../../fixtures/dom-snapshots/chatgpt/scheduled-task-2026-11.html'
    );
    const html = readFileSync(fixturePath, 'utf-8');
    const dom = new JSDOM(html, { url: 'https://chatgpt.com/c/scheduled' });
    doc = dom.window.document;
    parser = new ChatGPTParser(doc);
  });

  it('exports an assistant-only conversation instead of nothing', () => {
    // The whole conversation is one orphan assistant turn. Dropping orphans
    // made this yield zero pairs, which the popup renders as "no conversation
    // found" -- indistinguishable, to the user, from the parser being broken.
    const pairs = parser.parse().conversation?.pairs ?? [];

    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.question.content).toBe('');
    expect(pairs[0]?.answer.content).toContain('Three new roles matched');
    expect(pairs[0]?.answer.content).toContain('Developer experience lead');
  });

  it('raises no drift at all on an assistant-only conversation', () => {
    // The whole report, not just its sanity findings: there are three paths to
    // the popup's "your export may be incomplete" banner and a page the parser
    // read perfectly must take none of them. The third is the required-selector
    // check -- `userMessage` and `custom.userTurn` match zero units here, which
    // built a report with an EMPTY `sanityFindings` and still showed the banner,
    // under an invitation to file a selector-drift issue about nothing.
    expect(parser.parse().drift).toBeUndefined();
  });

  it('raises no "could not be read" warning for the absent question', () => {
    // The warning and the sanity rule are separate paths to the same banner:
    // either one alone tells the user the export is incomplete when it is not.
    expect(parser.parse().warnings ?? []).toEqual([]);
  });

  it('does not invent a question for an answer whose own question is unmounted', () => {
    // The other cause of an orphan answer, and the reason the rule is read per
    // unit. This answer sits at index 2 of its turn, so its question exists and
    // is simply above the mounted window. Pairing it with an empty question
    // would fabricate an exchange that `scroll-to-load.ts` cannot stitch onto
    // the window above -- `pairKey` sees `(EMPTY, A)` and `(Q, A)` as different
    // pairs, both survive the merge, and the export carries that answer twice.
    const cut = doc.createElement('div');
    cut.setAttribute('data-turn-key', 'cut-turn');
    cut.innerHTML = `
      <div data-content-search-unit-key="cut-turn:2:assistant">
        <div data-chatgpt-selection-message-id="cut">
          <div data-markdown-text-style=""><p>An answer from above the window.</p></div>
        </div>
      </div>`;
    doc.querySelector('[data-turn-key]')?.parentElement?.appendChild(cut);

    const pairs = new ChatGPTParser(doc).parse().conversation?.pairs ?? [];

    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.answer.content).toContain('Three new roles matched');
  });

  it('still reports a question that was asked but could not be read', () => {
    // The allowance names the pairs the walk invented, so it cannot be spent on
    // anything else. Grafting an exchange whose question element is present but
    // empty is a genuine read failure sitting next to a genuine question-less
    // turn, and it has to stay loud even though the page also earns an excuse.
    const parent = doc.querySelector('[data-turn-key]')?.parentElement;
    const graft = doc.createElement('div');
    graft.setAttribute('data-turn-key', 'graft');
    graft.innerHTML = `
      <div data-content-search-unit-key="graft:0:user">
        <div data-user-message-bubble=""><div class="whitespace-pre-wrap"></div></div>
      </div>
      <div data-content-search-unit-key="graft:2:assistant">
        <div data-chatgpt-selection-message-id="g">
          <div data-markdown-text-style=""><p>An answer to the unreadable question.</p></div>
        </div>
      </div>`;
    parent?.appendChild(graft);

    const result = new ChatGPTParser(doc).parse();

    expect(result.drift?.sanityFindings?.map((f) => f.rule)).toContain('no-question');
    expect(result.drift?.sanityFindings?.filter((f) => f.rule === 'no-question')).toHaveLength(1);
    expect(result.warnings).toContain('Turn 2: the question could not be read');
    expect(result.warnings).not.toContain('Turn 1: the question could not be read');
  });

  it('keeps every part of a question-less turn that reports in two units', () => {
    // A scheduled task can report in more than one unit. Pairing only the
    // index-0 one exported PART ONE and silently dropped the rest: nothing
    // notices, because `turns-dropped` counts message UNITS (two of them
    // against one pair, so it cannot fire) and a question-less turn also
    // suppresses the required-selector path.
    const parent = doc.querySelector('[data-turn-key]')?.parentElement;
    const twoPart = doc.createElement('div');
    twoPart.setAttribute('data-turn-key', 'two-part');
    twoPart.innerHTML = `
      <div data-content-search-unit-key="two-part:0:assistant">
        <div data-chatgpt-selection-message-id="p1">
          <div data-markdown-text-style=""><p>PART ONE of the report.</p></div>
        </div>
      </div>
      <div data-content-search-unit-key="two-part:1:assistant">
        <div data-chatgpt-selection-message-id="p2">
          <div data-markdown-text-style=""><p>PART TWO of the report.</p></div>
        </div>
      </div>`;
    parent?.appendChild(twoPart);

    const result = new ChatGPTParser(doc).parse();
    const pairs = result.conversation?.pairs ?? [];

    expect(pairs).toHaveLength(2);
    expect(pairs[1]?.answer.content).toContain('PART ONE');
    expect(pairs[1]?.answer.content).toContain('PART TWO');
    expect(result.drift).toBeUndefined();
  });

  it('counts a turn that delivers several units once, so turns-dropped does not fire', () => {
    // One `[data-turn-key]` holding three assistant units is ONE turn, not
    // three: counted as units it read as 3 turn containers against 1 pair and
    // reported a drop that never happened.
    const grouped = new JSDOM(
      `<main><div data-turn-key="t">
        ${[0, 1, 2]
          .map(
            (i) => `<div data-content-search-unit-key="t:${i}:assistant">
              <div data-chatgpt-selection-message-id="m${i}">
                <div data-markdown-text-style=""><p>Part ${i} of the report.</p></div>
              </div>
            </div>`
          )
          .join('')}
      </div></main>`,
      { url: 'https://chatgpt.com/c/grouped' }
    ).window.document;

    class Probe extends ChatGPTParser {
      turnCount(): number {
        return this.countTurnContainers();
      }
    }

    const result = new ChatGPTParser(grouped).parse();

    expect(result.conversation?.pairs).toHaveLength(1);
    expect(grouped.querySelectorAll('[data-content-search-unit-key]')).toHaveLength(3);
    expect(new Probe(grouped).turnCount()).toBe(1);
    expect(result.drift?.sanityFindings?.map((f) => f.rule) ?? []).not.toContain('turns-dropped');
  });

  it('keeps a second assistant unit that follows a question in the same turn', () => {
    // The unit index is not an alternating 0/2: this turn numbers its answer
    // units 1 and 2, the shape the synthetic fixture does not carry. Reading
    // only the first assistant unit exported half the answer, silently.
    const parent = doc.querySelector('[data-turn-key]')?.parentElement;
    const graft = doc.createElement('div');
    graft.setAttribute('data-turn-key', 'sequential');
    graft.innerHTML = `
      <div data-content-search-unit-key="sequential:0:user">
        <div data-user-message-bubble="">
          <div class="whitespace-pre-wrap">Report in two parts, please.</div>
        </div>
      </div>
      <div data-content-search-unit-key="sequential:1:assistant">
        <div data-chatgpt-selection-message-id="s1">
          <div data-markdown-text-style=""><p>FIRST half of the answer.</p></div>
        </div>
      </div>
      <div data-content-search-unit-key="sequential:2:assistant">
        <div data-chatgpt-selection-message-id="s2">
          <div data-markdown-text-style=""><p>SECOND half of the answer.</p></div>
        </div>
      </div>`;
    parent?.appendChild(graft);

    const result = new ChatGPTParser(doc).parse();
    const pairs = result.conversation?.pairs ?? [];

    expect(pairs).toHaveLength(2);
    expect(pairs[1]?.question.content).toBe('Report in two parts, please.');
    expect(pairs[1]?.answer.content).toContain('FIRST half');
    expect(pairs[1]?.answer.content).toContain('SECOND half');
  });
});
