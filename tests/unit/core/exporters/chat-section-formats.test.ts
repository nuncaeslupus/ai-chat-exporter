/**
 * A Claude project exports as one document: each chat's first pair carries
 * `section`, and every format must show it as a heading ahead of that chat.
 * Text below is invented; only the shape follows a project export.
 */

import { describe, it, expect, vi } from 'vitest';
import type { Conversation, ExportOptions, QAPair } from '../../../../src/core/types';
import { StructuredMarkdownExporter } from '../../../../src/core/exporters/structured-md-exporter';
import { TextExporter } from '../../../../src/core/exporters/txt-exporter';
import { PdfExporter } from '../../../../src/core/exporters/pdf-exporter';
import { DocxExporter } from '../../../../src/core/exporters/docx-exporter';
import { HtmlExporter } from '../../../../src/core/exporters/html-exporter';
import { JsonExporter } from '../../../../src/core/exporters/json-exporter';
import { blobToText } from '../../../utils/exporter-helpers';
import { extractDocxEntry, docxRunText } from '../../../utils/docx-helpers';

interface Call {
  method: string;
  args: unknown[];
}

const { instances, MockJsPDF } = vi.hoisted(() => {
  class MockJsPDF {
    calls: Call[] = [];
    internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };

    constructor(_options: unknown) {
      instances.push(this);
    }

    private record(method: string, args: unknown[]) {
      this.calls.push({ method, args });
    }

    setFontSize(...args: unknown[]) {
      this.record('setFontSize', args);
    }
    setFont(...args: unknown[]) {
      this.record('setFont', args);
    }
    setTextColor(...args: unknown[]) {
      this.record('setTextColor', args);
    }
    setDrawColor(...args: unknown[]) {
      this.record('setDrawColor', args);
    }
    setFillColor(...args: unknown[]) {
      this.record('setFillColor', args);
    }
    setLineWidth(...args: unknown[]) {
      this.record('setLineWidth', args);
    }
    text(...args: unknown[]) {
      this.record('text', args);
    }
    line(...args: unknown[]) {
      this.record('line', args);
    }
    rect(...args: unknown[]) {
      this.record('rect', args);
    }
    roundedRect(...args: unknown[]) {
      this.record('roundedRect', args);
    }
    addPage(...args: unknown[]) {
      this.record('addPage', args);
    }
    setPage(...args: unknown[]) {
      this.record('setPage', args);
    }
    addImage(...args: unknown[]) {
      this.record('addImage', args);
    }
    splitTextToSize(text: string) {
      return [text];
    }
    getTextWidth(text: string) {
      return text.length;
    }
    getNumberOfPages() {
      return 1;
    }
    output() {
      return new Blob(['pdf'], { type: 'application/pdf' });
    }
  }
  const instances: InstanceType<typeof MockJsPDF>[] = [];
  return { instances, MockJsPDF };
});

vi.mock('jspdf', () => ({ jsPDF: MockJsPDF }));

const pair = (n: number, section?: string): QAPair => ({
  id: `p${String(n)}`,
  index: n,
  selected: true,
  ...(section && { section }),
  question: { id: `q${String(n)}`, role: 'user', content: `Question ${String(n)}` },
  answer: { id: `a${String(n)}`, role: 'assistant', content: `Answer ${String(n)}` },
});

const pairs = [pair(0, 'Garden planning'), pair(1), pair(2, 'Soup recipes')];

const conversation = {
  id: 'c1',
  title: 'Weekend project',
  platform: 'claude',
  url: 'https://claude.ai/project/00000000-0000-4000-8000-000000000000',
  exportedAt: new Date('2026-12-18T00:00:00Z'),
  pairs,
} as unknown as Conversation;

const options: ExportOptions = { format: 'md', filename: 'test', showMetaInfo: false };

/** Each section heading appears once, before the question it opens. */
function expectSections(text: string): void {
  const garden = text.indexOf('Garden planning');
  const soup = text.indexOf('Soup recipes');
  expect(garden).toBeGreaterThanOrEqual(0);
  expect(garden).toBeLessThan(text.indexOf('Question 0'));
  expect(soup).toBeGreaterThan(text.indexOf('Answer 1'));
  expect(soup).toBeLessThan(text.indexOf('Question 2'));
}

describe('chat sections render as headings in every format', () => {
  it('md', async () => {
    const result = await new StructuredMarkdownExporter().export(conversation, pairs, options);
    const text = await blobToText(result.blob!);
    expect(text).toContain('## Garden planning');
    expectSections(text);
  });

  it('txt', async () => {
    const result = await new TextExporter().export(conversation, pairs, {
      ...options,
      format: 'txt',
    });
    expectSections(
      (await blobToText(result.blob!))
        .replace(/GARDEN PLANNING/, 'Garden planning')
        .replace(/SOUP RECIPES/, 'Soup recipes')
    );
  });

  it('html', async () => {
    const result = await new HtmlExporter().export(conversation, pairs, {
      ...options,
      format: 'html',
    });
    const text = await blobToText(result.blob!);
    expect(text).toContain('<h2 class="chat-section">Garden planning</h2>');
    expectSections(text);
  });

  it('json', async () => {
    const result = await new JsonExporter().export(conversation, pairs, {
      ...options,
      format: 'json',
    });
    const data = JSON.parse(await blobToText(result.blob!)) as { pairs: { section?: string }[] };
    expect(data.pairs.map((p) => p.section)).toEqual([
      'Garden planning',
      undefined,
      'Soup recipes',
    ]);
  });

  it('pdf', async () => {
    instances.length = 0;
    await new PdfExporter().export(conversation, pairs, { ...options, format: 'pdf' });
    const drawn = instances[0]!.calls
      .filter((c) => c.method === 'text')
      .map((c) =>
        Array.isArray(c.args[0]) ? (c.args[0] as string[]).join(' ') : String(c.args[0])
      )
      .join(' ');
    expectSections(drawn);
  });

  it('docx', async () => {
    const result = await new DocxExporter().export(conversation, pairs, {
      ...options,
      format: 'docx',
    });
    const xml = await extractDocxEntry(result.blob!, 'word/document.xml');
    expectSections(docxRunText(xml));
  });
});
