import { escapeHtml, sanitizeHtml } from './sanitize-html';
import { requireDoubleTildeStrikethrough } from './markdown-options';

export type MarkdownToHtml = (markdown: string, options?: { breaks?: boolean }) => string;

/**
 * Loads `marked` and returns the one renderer for markdown that a site's API
 * sends: exporters read sanitized HTML, not markdown.
 *
 * A tag typed in a message is text on the page, so it is escaped here rather
 * than passed through, where the sanitizer would drop it from the export.
 * `breaks` keeps single line breaks, as the page does for a question.
 */
export async function loadMarkdownToSafeHtml(): Promise<MarkdownToHtml> {
  const { Marked } = await import('marked');
  const marked = new Marked({ gfm: true, async: false });
  requireDoubleTildeStrikethrough(marked);
  marked.use({ renderer: { html: ({ text }) => escapeHtml(text) } });
  return (markdown, { breaks = false } = {}) =>
    sanitizeHtml(marked.parse(markdown, { breaks }) as string);
}
