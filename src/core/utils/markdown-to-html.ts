import { escapeHtml, sanitizeHtml } from './sanitize-html';
import { keepMath, requireDoubleTildeStrikethrough } from './markdown-options';

export type MarkdownToHtml = (markdown: string, options?: { breaks?: boolean }) => string;

/**
 * Loads `marked` and returns the one renderer for markdown that a site's API
 * sends: exporters read sanitized HTML, not markdown.
 *
 * A tag typed in a message is text on the page, so it is escaped here rather
 * than passed through, where the sanitizer would drop it from the export.
 * `breaks` keeps single line breaks, as the page does for a question: each line
 * becomes a paragraph, because the exporters' text runs cannot hold a `<br>`.
 */
export async function loadMarkdownToSafeHtml(): Promise<MarkdownToHtml> {
  const { Marked } = await import('marked');
  const marked = new Marked({ gfm: true, async: false });
  requireDoubleTildeStrikethrough(marked);
  keepMath(marked);
  marked.use({
    renderer: {
      html: ({ text }) => escapeHtml(text),
      br: () => '<br>\n', // the newline keeps the words on both sides apart
      paragraph({ tokens }) {
        const lines: (typeof tokens)[] = [[]];
        for (const token of tokens) {
          if (token.type === 'br') lines.push([]);
          else lines.at(-1)?.push(token);
        }
        return lines.map((line) => `<p>${this.parser.parseInline(line)}</p>\n`).join('');
      },
    },
  });
  return (markdown, { breaks = false } = {}) =>
    sanitizeHtml(marked.parse(markdown, { breaks }) as string);
}
