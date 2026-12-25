/** The document to print, made from the exported file. */

import { escapeHtmlText } from '../../core/exporters/code-highlight';
import type { ExportFormat } from '../../core/types';
import { requireDoubleTildeStrikethrough } from '../../core/utils/markdown-options';
import { escapeHtml, sanitizeHtml } from '../../core/utils/sanitize-html';
import { getUILanguage } from '../../shared/i18n';
import { MARKDOWN_PRINT_CSS } from './print-styles';

const PLAIN_TEXT_CSS = `
    body {
      font-family: 'Courier New', monospace;
      font-size: 12px;
      line-height: 1.6;
      margin: 2cm;
      white-space: pre-wrap;
      word-wrap: break-word;
    }
    @media print {
      body {
        margin: 0;
      }
    }`;

/**
 * What a printed chat never holds. The extension's content security policy
 * already refuses scripts; these would load, send or redirect without one.
 */
const NOT_PRINTED =
  'script, iframe, frame, object, embed, base, form, link, meta[http-equiv], foreignObject';

async function markdownToHtml(markdown: string): Promise<string> {
  const { Marked } = await import('marked');
  const marked = new Marked({ gfm: true, breaks: false });
  requireDoubleTildeStrikethrough(marked);
  marked.use({
    renderer: {
      code({ text, lang }) {
        // `tabindex="0"` (A11Y-1/#216): a scrollable code block with no
        // focusable target is unreachable by keyboard (WCAG 2.1.1).
        return `<pre tabindex="0"><code class="language-${escapeHtml(lang ?? 'plaintext')}">${escapeHtmlText(text)}</code></pre>`;
      },
    },
  });
  return `<div class="markdown-body">${sanitizeHtml(await marked.parse(markdown))}</div>`;
}

/** `text` is the exported file, in any format that is text. */
export async function printDocument(
  text: string,
  format: ExportFormat,
  title: string
): Promise<Document> {
  const html =
    format === 'html'
      ? text
      : `<!DOCTYPE html>
<html lang="${escapeHtml(getUILanguage())}">
<head><style>${format === 'md' ? MARKDOWN_PRINT_CSS : PLAIN_TEXT_CSS}</style></head>
<body>${format === 'md' ? await markdownToHtml(text) : escapeHtmlText(text)}</body>
</html>`;
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll(NOT_PRINTED).forEach((element) => {
    element.remove();
  });
  // "Save as PDF" suggests the title as the file name.
  parsed.title = title;
  return parsed;
}
