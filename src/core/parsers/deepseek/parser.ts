/**
 * DeepSeek-specific conversation parser
 *
 * Every selector comes from DEEPSEEK_SELECTORS; see that file for how they were
 * measured.
 */

import type {
  MediaItem,
  Message,
  ParserConfig,
  PlatformInfo,
  QAPair,
  WebSearchResult,
} from '../../types';
import { BaseParser } from '../base-parser';
import { DEEPSEEK_SELECTORS, DEEPSEEK_URL_PATTERNS, isDeepSeekUrl } from './selectors';

/** The page title is "<chat title> - DeepSeek". */
const TITLE_SUFFIX = ' - DeepSeek';

export class DeepSeekParser extends BaseParser {
  readonly platformInfo: PlatformInfo = {
    id: 'deepseek',
    name: 'DeepSeek',
    urlPatterns: DEEPSEEK_URL_PATTERNS,
  };

  readonly selectors = DEEPSEEK_SELECTORS;

  /** `textContent.length` of each pair's answer, for the drift check. */
  private turnLengths: number[] = [];

  canParse(): boolean {
    return (
      isDeepSeekUrl(this.getUrl()) &&
      this.document.querySelector(this.selectors.messageElement) !== null
    );
  }

  getTitle(): string {
    const title = this.document.title.trim();
    const name = title.endsWith(TITLE_SUFFIX) ? title.slice(0, -TITLE_SUFFIX.length).trim() : '';
    return name || 'DeepSeek Conversation';
  }

  /** The page names no model: it only has "DeepThink" and "Search" switches. */
  getModel(): string | null {
    return null;
  }

  protected override prepareClone(clone: Element): void {
    const doc = clone.ownerDocument;
    const { custom } = this.selectors;

    if (clone.matches(custom.userText)) {
      this.breakLines(clone);
      return;
    }

    clone.querySelectorAll(custom.codeBlock).forEach((block) => {
      const tabs = block.querySelector(custom.codeTabs);
      const banner = block.querySelector(custom.codeBanner);
      banner?.querySelectorAll('[role="button"]').forEach((button) => {
        button.remove();
      });
      const language = tabs ? 'mermaid' : banner?.textContent.trim().toLowerCase();
      const source = block.querySelector('pre');
      if (!source) {
        // Still on its drawing: `custom.sourceTab` did not get to the source.
        // Kept shorter than any source: the scroll-to-load pass keeps the
        // longer of two readings of a turn.
        const note = doc.createElement('p');
        note.textContent = '[Diagram]';
        block.replaceWith(note);
        return;
      }
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      if (language) code.className = `language-${language}`;
      code.textContent = source.textContent;
      pre.append(code);
      block.replaceWith(pre);
    });

    // A formula on its own line is a paragraph holding nothing else: DeepSeek
    // has no `.katex-display` around it.
    clone.querySelectorAll(':scope > p > .katex:only-child').forEach((formula) => {
      if (formula.parentElement?.textContent === formula.textContent) {
        formula.setAttribute('display', 'true');
      }
    });

    // "-1" on the page, drawn as a small round "1".
    clone.querySelectorAll(custom.citation).forEach((cite) => {
      cite.textContent = `[${cite.textContent.replace(/^-/, '').trim()}]`;
    });

    clone.querySelectorAll(custom.taskCheckbox).forEach((box) => {
      box.textContent = `${box.textContent} `;
    });
  }

  /** The question's line breaks are characters, which HTML would swallow. */
  private breakLines(clone: Element): void {
    const lines = clone.textContent.split('\n').filter((line) => line.trim() !== '');
    clone.replaceChildren(
      ...lines.map((line) => {
        const paragraph = clone.ownerDocument.createElement('p');
        paragraph.textContent = line;
        return paragraph;
      })
    );
  }

  /**
   * Pair each question with the answer in the next row.
   *
   * Rows unmount as the chat scrolls, so a window can start with an answer
   * whose question is not on the page: it is skipped here and picked up by the
   * scroll-to-load pass, which joins windows on the pair id. That id is the
   * question's row key for the same reason.
   */
  protected extractQAPairs(config: ParserConfig): QAPair[] {
    const pairs: QAPair[] = [];
    this.turnLengths = [];

    this.document.querySelectorAll(this.selectors.messageElement).forEach((row) => {
      const key = `deepseek-${row.getAttribute('data-virtual-list-item-key') ?? ''}`;
      const question = row.querySelector(this.selectors.userMessage);
      if (question) {
        pairs.push(
          this.createQAPair(
            pairs.length,
            this.extractQuestion(question, `${key}-q`, config),
            this.createMessage('assistant', '', undefined, `${key}-a`),
            key
          )
        );
        this.turnLengths.push(-1);
        return;
      }
      const pair = pairs[pairs.length - 1];
      const answer = row.querySelector(this.selectors.assistantMessage);
      if (!pair || !answer) return;
      this.fillAnswer(pair.answer, answer, config);
      this.turnLengths[pairs.length - 1] =
        answer.querySelector(this.selectors.messageContent)?.textContent.length ?? -1;
    });

    return pairs;
  }

  private extractQuestion(element: Element, id: string, config: ParserConfig): Message {
    const { custom } = this.selectors;
    const text = element.querySelector(custom.userText);
    let { content, htmlContent } = text
      ? this.extractContent(text, config.preserveHtml)
      : { content: '', htmlContent: undefined };

    const files: string[] = [];
    const media: MediaItem[] = [];
    element.querySelectorAll(custom.attachment).forEach((attachment) => {
      const img = attachment.querySelector('img');
      const src = img && this.imageSource(img);
      const name =
        img?.getAttribute('alt')?.trim() ||
        // The name is the chip's first text; "TXT 48B" follows it.
        [...attachment.querySelectorAll('*')]
          .find((el) => el.childElementCount === 0 && el.textContent.trim() !== '')
          ?.textContent.trim();
      if (src) {
        media.push({ kind: 'image', src, ...(name ? { alt: name } : {}) });
      } else if (name) {
        files.push(name);
      }
    });

    if (files.length > 0) {
      const note = this.document.createElement('p');
      note.textContent = `[Attached: ${files.join(', ')}]`;
      content = [content, note.textContent].filter(Boolean).join('\n\n');
      if (config.preserveHtml) htmlContent = `${htmlContent ?? ''}${note.outerHTML}`;
    }

    const message = this.createMessage('user', content, htmlContent, id);
    if (media.length > 0) message.metadata = { media };
    return message;
  }

  /**
   * An uploaded picture is a `blob:` URL, which means nothing outside this
   * page, so the picture itself goes into the export.
   */
  private imageSource(img: HTMLImageElement): string | null {
    if (!img.src.startsWith('blob:')) return img.src || null;
    if (!img.complete || img.naturalWidth === 0) return null;
    try {
      const canvas = this.document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d')?.drawImage(img, 0, 0);
      return canvas.toDataURL('image/png');
    } catch {
      return null;
    }
  }

  private fillAnswer(answer: Message, element: Element, config: ParserConfig): void {
    const parts = [...element.querySelectorAll(this.selectors.messageContent)].map((el) =>
      this.extractContent(el, config.preserveHtml)
    );
    answer.content = parts
      .map((part) => part.content)
      .filter(Boolean)
      .join('\n\n');
    const html = parts.map((part) => part.htmlContent ?? '').join('');
    if (html) answer.htmlContent = html;

    const sources = this.extractSources(element);
    if (sources) answer.metadata = { webSearches: [sources] };
  }

  /**
   * The pages the answer cites. The rest of the "36 web pages" it looked at are
   * in a side panel, and were not used.
   */
  private extractSources(element: Element): WebSearchResult | null {
    const urls = new Set<string>();
    element.querySelectorAll(this.selectors.custom.citation).forEach((cite) => {
      const url = cite.closest('a')?.href;
      if (url) urls.add(url);
    });
    if (urls.size === 0) return null;
    return {
      query: 'Web search',
      resultCount: urls.size,
      results: [...urls].map((url) => {
        const domain = new URL(url).hostname.replace(/^www\./, '');
        return { title: domain, url, domain };
      }),
    };
  }

  looseAnswerLength(): number {
    const { userMessage, messageContent } = this.selectors;
    return this.document.querySelector(userMessage)
      ? 0
      : (this.document.querySelector(messageContent)?.textContent.length ?? 0);
  }

  /** Inside one long answer there is no whole exchange yet, which is no failure. */
  protected override collectWarnings(pairs: QAPair[]): string[] | undefined {
    return this.looseAnswerLength() > 0 ? undefined : super.collectWarnings(pairs);
  }

  protected override turnTextLengthsFor(): number[] {
    return this.turnLengths;
  }
}
