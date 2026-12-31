/**
 * Gemini-specific conversation parser
 *
 * Every selector comes from GEMINI_SELECTORS; see that file for how they were
 * verified against a live capture.
 */

import { getMessage } from '../../../shared/i18n';
import { shorten } from '../../utils/shorten';
import type { PlatformInfo, ParserConfig, QAPair, WebSearchResult } from '../../types';
import { BaseParser } from '../base-parser';
import { hasNonTextContent } from '../../drift/output-sanity';
import { GEMINI_SELECTORS, GEMINI_DEEP_RESEARCH_SELECTORS, isGeminiUrl } from './selectors';

type SourceResult = NonNullable<WebSearchResult['results']>[number];

const MAX_CAPTION_LENGTH = 120;

/**
 * Parser for Gemini conversations
 */
export class GeminiParser extends BaseParser {
  readonly platformInfo: PlatformInfo = {
    id: 'gemini',
    name: 'Gemini',
  };

  readonly selectors = GEMINI_SELECTORS;

  /**
   * `textContent.length` of each pair's source `model-response`,
   * index-aligned with the pairs `extractQAPairs` emits. Feeds
   * `turnTextLengthsFor` so the `content-shortfall` drift rule can fire for
   * Gemini (it is otherwise permanently suppressed -- see base-parser.ts).
   */
  private turnLengths: number[] = [];

  canParse(): boolean {
    if (!isGeminiUrl(this.getUrl())) {
      return false;
    }
    return this.document.querySelector(this.selectors.conversationContainer) !== null;
  }

  getTitle(): string {
    return (
      this.textOf(this.selectors.conversationTitle) ??
      // The sidebar may not list the open chat. Since 2026-12 the page's own
      // title names it: "My chat - Google Gemini".
      /^(.+) - Google Gemini$/.exec(this.document.title)?.[1] ??
      getMessage('defaultConversationTitle', 'Gemini')
    );
  }

  /**
   * Gemini exposes no model slug anywhere in the DOM. The composer's mode
   * picker is the closest thing, but its label is a *mode*: sometimes a model
   * family ("Flash", "Pro"), sometimes an effort tier ("Extended"). Reporting
   * it bare would put `Model: Extended` in an export header — a model name that
   * does not exist. So it is reported as what it is, which stays true either
   * way and still carries the information.
   *
   * ponytail: no allow-list of "real" model names — that would be a guess about
   * a value set we cannot see (the picker menu is closed in every capture) and
   * would silently drop labels the day Gemini renames one.
   */
  getModel(): string | null {
    const mode = this.textOf(this.selectors.modelIndicator);
    return mode === null ? null : getMessage('geminiMode', mode);
  }

  /**
   * Whitespace-collapsed text of the first match, or null when absent or blank.
   * Angular templates wrap label text across lines, so a raw `trim()` leaves
   * newlines inside a title that then reaches the filename builder.
   */
  private textOf(selector: string | undefined): string | null {
    const text = selector
      ? this.document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim()
      : undefined;
    return text === undefined || text === '' ? null : text;
  }

  /**
   * Extract Q&A pairs from the Gemini DOM.
   *
   * Gemini nests the question and its answer in the same
   * `.conversation-container`, so pairing is structural — no index zipping.
   *
   * A turn missing one half is emitted anyway, with that half empty and a
   * warning from `collectWarnings`. Dropping the whole container (the previous
   * behaviour) silently loses the question too, which is how an entire Deep
   * Research turn could disappear from an export with no signal.
   */
  /**
   * Gemini Canvas (2026-12): the answer holds an `immersive-entry-chip` whose
   * Preview is a cross-origin iframe, so only its title survived the export.
   * When the chip is in Code view its source is in a Monaco editor
   * (`.view-line`s, positioned by `top`): export that as a code block.
   * Otherwise say how to include it.
   */
  protected override prepareClone(clone: Element): void {
    // Some turns (seen live 2026-12-15) mark the visible question line
    // aria-hidden and repeat it in a visually hidden "You said ..." heading.
    // Cleanup drops both, so unhide the line; the heading still goes.
    clone.querySelectorAll('.query-text-line[aria-hidden="true"]').forEach((line) => {
      line.removeAttribute('aria-hidden');
    });
    // "You can also:" and its suggestion buttons.
    clone.querySelectorAll('elicitations').forEach((suggestions) => {
      suggestions.remove();
    });
    // An uploaded file is drawn as a button, which the cleanup drops. Google
    // does not let a page read uploaded pictures, so those are linked.
    clone.querySelectorAll('user-query-file-preview').forEach((preview) => {
      const doc = preview.ownerDocument;
      const line = doc.createElement('p');
      // A file's own picture is only the icon of its type.
      const image = preview.querySelector<HTMLImageElement>('img:not([src*="drive-thirdparty"])');
      if (image?.src.startsWith('blob:')) {
        // Just sent, before a reload: this copy can be read, and its address
        // dies with the page, so keep the picture (seen live 2026-12-31).
        const picture = doc.createElement('img');
        picture.src = image.src;
        picture.alt = getMessage('attachedPicture');
        // The words too: a picture alone reads as an empty question.
        line.append(picture, picture.alt);
      } else if (image) {
        const link = doc.createElement('a');
        link.href = image.src;
        link.textContent = getMessage('attachedPicture');
        line.append(link);
      } else {
        const name = preview.querySelector('button')?.getAttribute('aria-label')?.trim();
        line.textContent = name ? getMessage('attachedFiles', name) : getMessage('attachedFile');
      }
      preview.replaceWith(line);
    });
    // The hidden description of a generated picture is its whole prompt
    // (4,508 characters seen live), and the exports print it as a caption.
    clone.querySelectorAll('generated-image img').forEach((image) => {
      const alt = (image.getAttribute('alt') ?? '').replaceAll(', AI generated', '');
      image.setAttribute('alt', shorten(alt, MAX_CAPTION_LENGTH));
    });
    clone.querySelectorAll('immersive-entry-chip').forEach((chip) => {
      const doc = chip.ownerDocument;
      const title =
        chip
          .querySelector('inline-preview > div, inline-preview div')
          ?.firstChild?.textContent?.trim() || 'Canvas';
      const lines = Array.from(chip.querySelectorAll('xap-code-editor .view-line'))
        .map((line) => ({
          top: parseFloat(/top:\s*([\d.]+)px/.exec(line.getAttribute('style') ?? '')?.[1] ?? '0'),
          text: (line.textContent ?? '').replace(/\u00a0/g, ' '),
        }))
        .sort((a, b) => a.top - b.top)
        .map((l) => l.text);
      const box = doc.createElement('div');
      const heading = doc.createElement('p');
      const strong = doc.createElement('strong');
      strong.textContent = `Canvas: ${title}`;
      heading.append(strong);
      box.append(heading);
      if (lines.length > 0) {
        const pre = doc.createElement('pre');
        const code = doc.createElement('code');
        code.className = 'language-html';
        code.textContent = lines.join('\n');
        pre.append(code);
        box.append(pre);
      } else {
        heading.append(doc.createTextNode(` ${getMessage('canvasPreviewNote')}`));
      }
      // Gemini can drop the chip straight into an <ol>/<ul> (not in an <li>),
      // where a list reader never looks: put it after the list instead.
      const host = chip.closest('.attachment-container') ?? chip;
      const list = host.parentElement?.closest('ol, ul');
      if (list && !host.closest('li')) {
        list.after(box);
        host.remove();
      } else {
        chip.replaceWith(box);
      }
    });
  }

  protected extractQAPairs(config: ParserConfig): QAPair[] {
    const pairs: QAPair[] = [];
    const containers: Element[] = [];
    this.turnLengths = [];

    this.document.querySelectorAll(this.selectors.messageElement).forEach((container) => {
      const questionElement = container.querySelector(this.selectors.userMessage);
      // A model response can render more than one message-content block (e.g.
      // an extension/tool result alongside prose); querySelectorAll + join
      // matches ChatGPT's and Claude's multi-block handling instead of
      // silently keeping only the first block.
      const answerElements = container.querySelectorAll(this.selectors.messageContent);

      const question = questionElement
        ? this.extractContent(questionElement, config.preserveHtml)
        : { content: '' };
      const answerParts = Array.from(answerElements).map((el) =>
        this.extractContent(el, config.preserveHtml)
      );
      const answer = {
        content: answerParts
          .map((p) => p.content)
          .filter(Boolean)
          .join('\n\n'),
        htmlContent: answerParts.some((p) => p.htmlContent)
          ? answerParts
              .map((p) => p.htmlContent)
              .filter(Boolean)
              .join('\n')
          : undefined,
      };
      // "Create video" / "Create music" render their player inside
      // `model-response` but outside the `.markdown` body, so the clip has to
      // be picked up separately or it never reaches the export.
      const responseElement = container.querySelector(this.selectors.assistantMessage);
      const media = responseElement ? this.extractMedia(responseElement) : [];

      if (!question.content && !answer.content && media.length === 0) {
        return;
      }

      const answerMessage = this.createMessage('assistant', answer.content, answer.htmlContent);
      if (media.length > 0) {
        answerMessage.metadata = { ...answerMessage.metadata, media };
      }

      pairs.push(
        this.createQAPair(
          pairs.length,
          this.createMessage('user', question.content, question.htmlContent),
          answerMessage
        )
      );
      containers.push(container);
      // The response's text only: a long prompt with a short reply is no shortfall.
      this.turnLengths.push(responseElement?.textContent?.length ?? -1);
    });

    this.attachDeepResearchReport(pairs, containers, config);

    return pairs;
  }

  protected override turnTextLengthsFor(): number[] {
    return this.turnLengths;
  }

  /**
   * Flag half-empty turns so a partially-read conversation is visible to the
   * user instead of quietly shipping a blank question or answer.
   */
  protected override collectWarnings(pairs: QAPair[]): string[] | undefined {
    const warnings = super.collectWarnings(pairs) ?? [];

    for (const pair of pairs) {
      const turn = String(pair.index + 1);
      if (!pair.question.content) {
        warnings.push(`Turn ${turn}: the question could not be read`);
      }
      // A media-only answer (a generated image or clip, no prose) is read fine.
      if (!pair.answer.content && !hasNonTextContent(pair.answer)) {
        warnings.push(`Turn ${turn}: the answer could not be read`);
      }
    }

    return warnings.length > 0 ? warnings : undefined;
  }

  /**
   * Fold an open Deep Research report into the turn that links to it.
   *
   * The report body is appended to that turn's answer rather than filed under
   * new metadata: it *is* the assistant's answer, only rendered in a side
   * panel, and every exporter already renders an answer. (The ChatGPT parser
   * does the same thing for its multi-`message-content` research turns.) The
   * cited sources go to `metadata.webSearches`, the shape ChatGPT and Claude
   * already use for citations.
   *
   * ponytail: the panel's `thinking-panel` (42 steps, ~60k chars in the
   * capture) is deliberately left out — it is the model's internal narration,
   * collapsed by default in the UI, and would dwarf the report in every export.
   * Add it as a separate artifact if users ask for it.
   */
  private attachDeepResearchReport(
    pairs: QAPair[],
    containers: Element[],
    config: ParserConfig
  ): void {
    const selectors = GEMINI_DEEP_RESEARCH_SELECTORS;
    const panel = this.document.querySelector(selectors.panel);
    const body = panel?.querySelector(selectors.body);
    if (!panel || !body) {
      return;
    }

    // Only one immersive panel is open at a time, so the chip is the only link
    // back to its turn; fall back to the last turn when the chip is missing.
    const chipIndex = containers.findIndex((c) => c.querySelector(selectors.entryChip));
    const target = pairs[chipIndex >= 0 ? chipIndex : pairs.length - 1];
    if (!target) {
      return;
    }

    const report = this.extractContent(body, config.preserveHtml);
    if (!report.content) {
      return;
    }

    target.answer.content = [target.answer.content, report.content].filter(Boolean).join('\n\n');
    if (report.htmlContent) {
      target.answer.htmlContent = `${target.answer.htmlContent ?? ''}${report.htmlContent}`;
    }

    const results = this.extractDeepResearchSources(panel);
    if (results.length > 0) {
      const reportTitle = panel.querySelector(selectors.title)?.textContent.trim();
      const search: WebSearchResult = {
        query: reportTitle === undefined || reportTitle === '' ? 'Deep Research' : reportTitle,
        resultCount: results.length,
        results,
      };
      target.answer.metadata = { ...target.answer.metadata, webSearches: [search] };
    }
  }

  /**
   * The sources the Deep Research report cited, as `WebSearchResult` entries.
   */
  private extractDeepResearchSources(panel: Element): SourceResult[] {
    const selectors = GEMINI_DEEP_RESEARCH_SELECTORS;
    const sources: SourceResult[] = [];

    panel.querySelectorAll(selectors.source).forEach((item) => {
      const url = item.querySelector(selectors.sourceUrl)?.getAttribute('href');
      if (!url) {
        return;
      }
      const domain = item.querySelector(selectors.sourceDomain)?.textContent.trim() ?? '';
      const title = item.querySelector(selectors.sourceTitle)?.textContent.trim() ?? '';
      const source: SourceResult = { title: title || domain || url, url };
      if (domain) {
        source.domain = domain;
      }
      sources.push(source);
    });

    return sources;
  }
}
