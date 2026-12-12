import { describe, it, expect } from 'vitest';
import { HtmlExporter } from '../../../../src/core/exporters/html-exporter';
import {
  blobToText,
  createTestConversation,
  createTestQAPair,
} from '../../../utils/exporter-helpers';

async function exportHtml(answerHtml: string): Promise<string> {
  const base = createTestQAPair(0, 'Q', 'A');
  const pair = { ...base, answer: { ...base.answer, htmlContent: answerHtml } };
  const conv = createTestConversation([pair] as Parameters<typeof createTestConversation>[0]);
  const result = await new HtmlExporter().export(conv, conv.pairs, {
    format: 'html',
    filename: 't',
    showMetaInfo: false,
  });
  return blobToText(result.blob!);
}

function printCss(html: string): string {
  const start = html.indexOf('@media print');
  return html.slice(start, html.indexOf('</style>', start));
}

describe('HTML export: code blocks (checklist L1, L5)', () => {
  it('wraps long code lines when printed instead of cutting them off', async () => {
    const css = printCss(await exportHtml('<pre><code>x</code></pre>'));
    const pre = css.slice(css.indexOf('.message-content pre'));
    expect(pre).toMatch(/white-space:\s*pre-wrap/);
    expect(pre).not.toMatch(/^[^}]*overflow:\s*hidden/);
  });

  it('tags a code block with its language, and shows no tag when unknown', async () => {
    const known = await exportHtml('<pre><code class="language-python">x = 1</code></pre>');
    expect(known).toContain('<div class="code-label">PYTHON</div>');
    const unknown = await exportHtml('<pre><code>x = 1</code></pre>');
    expect(unknown).not.toContain('<div class="code-label">');
  });
});
