/**
 * A picture the conversation holds as a `data:` URL (DeepSeek, Grok). Word and
 * plain text printed the whole URL: pages of base64.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DocxExporter } from '../../../../src/core/exporters/docx-exporter';
import { StructuredMarkdownExporter } from '../../../../src/core/exporters/structured-md-exporter';
import { TextExporter } from '../../../../src/core/exporters/txt-exporter';
import { loadImagesParallel } from '../../../../src/core/utils/image-loader';
import { sanitizeTextForPDF } from '../../../../src/core/utils/pdf-characters';
import type { ExportOptions, QAPair } from '../../../../src/core/types';
import {
  blobToText,
  createTestConversation,
  createTestQAPair,
} from '../../../utils/exporter-helpers';
import { extractDocxEntry } from '../../../utils/docx-helpers';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

vi.mock('../../../../src/core/utils/image-loader', () => ({ loadImagesParallel: vi.fn() }));

const DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';
const options: ExportOptions = { format: 'docx', filename: 'test', showMetaInfo: false };

const plain = createTestQAPair(0, 'Look', 'Nice');
const pair: QAPair = {
  ...plain,
  question: {
    ...plain.question,
    metadata: { media: [{ kind: 'image', src: DATA_URL, alt: 'red-square.png' }] },
  },
};
const conversation = createTestConversation([pair]);

const docx = async (): Promise<string> => {
  const result = await new DocxExporter().export(conversation, [pair], options);
  return extractDocxEntry(result.blob!, 'word/document.xml');
};

describe('a picture embedded in the conversation', () => {
  beforeEach(() => {
    // A phone screenshot: taller than a page if only its width is limited.
    vi.mocked(loadImagesParallel).mockResolvedValue(
      new Map([[DATA_URL, { dataUrl: DATA_URL, format: 'PNG', width: 1000, height: 2000 }]])
    );
  });

  it('is a picture in Word that fits on the page', async () => {
    const xml = await docx();
    expect(xml).toContain('<w:drawing>');
    expect(xml).toContain('red-square.png');
    expect(xml).toContain(`cx="${250 * 9525}" cy="${500 * 9525}"`);
    expect(xml).not.toContain('base64');
  });

  it('is named in Word when it cannot be decoded', async () => {
    vi.mocked(loadImagesParallel).mockResolvedValue(new Map([[DATA_URL, null]]));
    const xml = await docx();
    expect(xml).toContain('[Image: red-square.png]');
    expect(xml).not.toContain('base64');
  });

  it('is named in plain text', async () => {
    const result = await new TextExporter().export(conversation, [pair], options);
    const text = await blobToText(result.blob!);
    expect(text).toContain('[Image: red-square.png]');
    expect(text).not.toContain('base64');
  });
});

it('writes checklist boxes in PDF, whose fonts have none', () => {
  expect(sanitizeTextForPDF('☐ open ☑ done')).toBe('[ ] open [x] done');
});

it('keeps the title of a cited page as text in Markdown', async () => {
  const cited: QAPair = {
    ...plain,
    answer: {
      ...plain.answer,
      metadata: {
        webSearches: [
          {
            query: 'Web search',
            resultCount: 1,
            results: [{ title: '![x](y) *z*', url: 'https://example.org/', domain: '' }],
          },
        ],
      },
    },
  };
  const result = await new StructuredMarkdownExporter().export(
    createTestConversation([cited]),
    [cited],
    { ...options, format: 'md' }
  );
  expect(await blobToText(result.blob!)).toContain('[!\\[x\\](y) \\*z\\*](https://example.org/)');
});
