/**
 * Grok-specific conversation parser
 *
 * Every selector comes from GROK_SELECTORS; see that file for how they were
 * measured. What the page does not hold (the pages an answer cites, the source
 * of a diagram, message times) is added from Grok's API by `GrokApiService`.
 */

import { getMessage } from '../../../shared/i18n';
import type { MediaItem, Message, ParserConfig, PlatformInfo, QAPair } from '../../types';
import { BaseParser } from '../base-parser';
import { diagramPlaceholder, GROK_SELECTORS, GROK_URL_PATTERNS, isGrokUrl } from './selectors';

/** The page title is "<chat title> - Grok". */
const TITLE_SUFFIX = ' - Grok';

export class GrokParser extends BaseParser {
  readonly platformInfo: PlatformInfo = {
    id: 'grok',
    name: 'Grok',
    urlPatterns: GROK_URL_PATTERNS,
  };

  readonly selectors = GROK_SELECTORS;

  /** `textContent.length` of each pair's answer, for the drift check. */
  private turnLengths: number[] = [];

  canParse(): boolean {
    return (
      isGrokUrl(this.getUrl()) &&
      this.document.querySelector(this.selectors.messageElement) !== null
    );
  }

  getTitle(): string {
    const title = this.document.title.trim();
    const name = title.endsWith(TITLE_SUFFIX) ? title.slice(0, -TITLE_SUFFIX.length).trim() : '';
    return name || getMessage('defaultConversationTitle', 'Grok');
  }

  /** The page only names the model the next question would go to. */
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
      const source = block.querySelector('pre');
      const drawing = block.querySelector('[role="img"]');
      if (!source && !drawing) return;
      const language = block.querySelector('bdi')?.textContent.trim().toLowerCase() ?? '';
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      if (language && !/\s/.test(language)) code.className = `language-${language}`;
      code.textContent = source ? source.textContent : diagramPlaceholder();
      pre.append(code);
      block.replaceWith(pre);
    });

    clone.querySelectorAll(custom.taskCheckbox).forEach((box) => {
      box.replaceWith(box.getAttribute('aria-checked') === 'true' ? '☑ ' : '☐ ');
    });

    clone.querySelectorAll(custom.displayFormula).forEach((formula) => {
      if (formula.closest('p')) return;
      const paragraph = doc.createElement('p');
      formula.replaceWith(paragraph);
      paragraph.append(formula);
    });

    // The picture is in a tile once it has loaded, and until then only in a
    // hidden copy after the row.
    clone.querySelectorAll(custom.generatedImages).forEach((row) => {
      const holder = row.parentElement ?? row;
      const drawn = [...row.querySelectorAll('img')];
      const images = drawn.length > 0 ? drawn : [...holder.querySelectorAll('img')];
      const alt = row.querySelector('button[aria-label]')?.getAttribute('aria-label') ?? '';
      const paragraphs = images.map((img) => {
        const paragraph = doc.createElement('p');
        const picture = doc.createElement('img');
        picture.src = img.src;
        picture.alt = img.alt || alt;
        paragraph.append(picture);
        return paragraph;
      });
      holder.querySelectorAll('img').forEach((img) => {
        img.remove();
      });
      row.replaceWith(...paragraphs);
    });

    clone.querySelectorAll(`${custom.chrome}, ${custom.linkIcon}`).forEach((el) => {
      el.remove();
    });
  }

  /**
   * Pair each question with the answers in the rows after it. A question whose
   * answer row is not drawn yet is left out: exported now, it would look
   * unanswered.
   */
  protected extractQAPairs(config: ParserConfig): QAPair[] {
    const pairs: QAPair[] = [];
    this.turnLengths = [];

    this.document.querySelectorAll(this.selectors.messageElement).forEach((row) => {
      const id = row.querySelector(this.selectors.custom.message)?.id.replace(/^response-/, '');
      const question = row.querySelector(this.selectors.userMessage);
      if (question && row.nextElementSibling?.matches(this.selectors.custom.pendingTurn)) {
        return;
      }
      if (question) {
        pairs.push(
          this.createQAPair(
            pairs.length,
            this.extractQuestion(row, id, config),
            this.createMessage('assistant', ''),
            id && `grok-${id}`
          )
        );
        this.turnLengths.push(-1);
        return;
      }
      const pair = pairs[pairs.length - 1];
      const answer = row.querySelector(this.selectors.assistantMessage);
      if (!pair || !answer) return;
      if (id) pair.answer.id = id;
      this.addAnswer(pair.answer, answer, config);
      this.turnLengths[pairs.length - 1] =
        answer.querySelector(this.selectors.messageContent)?.textContent.length ?? -1;
    });

    return pairs;
  }

  private extractQuestion(row: Element, id: string | undefined, config: ParserConfig): Message {
    const { custom } = this.selectors;
    const text = row.querySelector(custom.userText);
    let { content, htmlContent } = text
      ? this.extractContent(text, config.preserveHtml)
      : { content: '', htmlContent: undefined };

    const media: MediaItem[] = [];
    row.querySelectorAll(custom.attachedImage).forEach((tile) => {
      const src = tile.querySelector('img')?.src;
      const alt = tile.querySelector('button')?.getAttribute('aria-label')?.trim();
      if (src) media.push({ kind: 'image', src, ...(alt ? { alt } : {}) });
    });

    const files = [...row.querySelectorAll(custom.attachedFile)]
      .map((chip) => chip.textContent.trim())
      .filter(Boolean);
    if (files.length > 0) {
      const note = this.document.createElement('p');
      note.textContent = `[${getMessage('attachedFiles', files.join(', '))}]`;
      content = [content, note.textContent].filter(Boolean).join('\n\n');
      if (config.preserveHtml) htmlContent = `${htmlContent ?? ''}${note.outerHTML}`;
    }

    const message = this.createMessage('user', content, htmlContent, id);
    if (media.length > 0) message.metadata = { media };
    return message;
  }

  private addAnswer(answer: Message, element: Element, config: ParserConfig): void {
    const { messageContent, custom } = this.selectors;
    const written = [...element.querySelectorAll(messageContent)].filter((el) =>
      el.hasChildNodes()
    );
    const parts = written.length > 0 ? written : element.querySelectorAll(custom.stoppedNote);
    parts.forEach((el) => {
      const part = this.extractContent(el, config.preserveHtml);
      answer.content = [answer.content, part.content].filter(Boolean).join('\n\n');
      const html = `${answer.htmlContent ?? ''}${part.htmlContent ?? ''}`;
      if (html) answer.htmlContent = html;
    });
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
