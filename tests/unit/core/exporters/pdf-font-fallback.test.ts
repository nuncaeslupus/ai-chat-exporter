/**
 * R-2c: the PDF draws scripts the embedded faces lack (CJK, Cyrillic, Greek,
 * Latin Extended) with the fallback slices shipped under fonts/pdf/, using the
 * real jsPDF so wrapping and glyph embedding are exercised end to end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import type { Conversation, QAPair } from '../../../../src/core/types';
import { PdfExporter } from '../../../../src/core/exporters/pdf-exporter';
import { wrap } from '../../../../src/core/exporters/pdf-font-fallback';
import { WARNING_KEYS } from '../../../../src/shared/constants';

vi.mock('../../../../src/core/utils/image-loader', () => ({
  loadImagesParallel: vi.fn(() => Promise.resolve(new Map())),
}));

const FONTS = resolve(__dirname, '../../../../build/.generated/pdf-fonts');

function conversationWith(answer: string): { conversation: Conversation; pairs: QAPair[] } {
  const pair: QAPair = {
    id: 'pair-0',
    index: 0,
    selected: true,
    question: { id: 'q-0', role: 'user', content: 'Translate, please' },
    answer: {
      id: 'a-0',
      role: 'assistant',
      content: answer,
      htmlContent: answer
        .split('\n')
        .map((line) => `<p>${line}</p>`)
        .join(''),
    },
  };
  return {
    conversation: {
      id: 'c',
      title: 'Fallback fonts 多语言',
      platform: 'chatgpt',
      pairs: [pair],
      url: 'https://chatgpt.com/c/test',
      exportedAt: new Date('2025-01-01T12:00:00Z'),
    },
    pairs: [pair],
  };
}

const SAMPLE = [
  '<table><tr><th>名称</th><th>说明</th></tr><tr><td>中文单元格</td><td>这是一个很长的表格单元格内容，用来检查表格中的中文是否会在列宽之内自动换行，而不会跨到旁边的列。</td></tr></table>',
  '中文：这是一个很长的句子，用来检查没有空格的文字是否会在页面宽度内正确换行，而不会超出右边距。',
  '日本語：これは日本語の文章です。漢字とひらがなとカタカナ。',
  '한국어: 이것은 한국어 문장입니다.',
  'Українська: Привіт, як справи?',
  'Ελληνικά: Καλημέρα κόσμε',
  'Polski: Zażółć gęślą jaźń. Türkçe: Şişli, ığdır. Tiếng Việt: Xin chào thế giới.',
].join('\n');

describe.skipIf(!existsSync(resolve(FONTS, 'index.json')))('PDF fallback fonts', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', {
      runtime: { getURL: (path: string) => `ext://${path.replace('fonts/pdf/', '')}` },
    });
    vi.stubGlobal('fetch', (url: string) => {
      const file = resolve(FONTS, url.replace('ext://', ''));
      const bytes = readFileSync(file);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(JSON.parse(bytes.toString('utf-8')) as unknown),
        arrayBuffer: () =>
          Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)),
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exports every shipped script without the unsupported-script warning', async () => {
    const { conversation, pairs } = conversationWith(SAMPLE);
    const result = await new PdfExporter().export(conversation, pairs, {
      format: 'pdf',
      filename: 'fallback',
      showMetaInfo: true,
    });

    expect(result.success).toBe(true);
    expect(result.warning).not.toBe(WARNING_KEYS.PDF_UNSUPPORTED_SCRIPT);
    const pdf = Buffer.from(await result.blob!.arrayBuffer()).toString('latin1');
    for (const face of ['sc-', 'jp-', 'kr-', 'body-cyrillic', 'body-greek', 'body-latin-ext']) {
      expect(pdf).toContain(`/FontName /${face}`);
    }
    if (process.env.PDF_FALLBACK_OUT) {
      writeFileSync(process.env.PDF_FALLBACK_OUT, Buffer.from(pdf, 'latin1'));
    }
  });

  it('keeps the warning for scripts that need shaping (Devanagari)', async () => {
    const { conversation, pairs } = conversationWith('हिन्दी पाठ');
    const result = await new PdfExporter().export(conversation, pairs, {
      format: 'pdf',
      filename: 'hindi',
      showMetaInfo: false,
    });
    expect(result.warning).toBe(WARNING_KEYS.PDF_UNSUPPORTED_SCRIPT);
  });
});

describe('wrap', () => {
  const measure = (s: string) => [...s].length;

  it('breaks between CJK characters, which have no spaces', () => {
    expect(wrap('这是一个句子', 4, measure)).toEqual(['这是一个', '句子']);
  });

  it('never starts a line with closing punctuation', () => {
    expect(wrap('一二三四。', 4, measure)).toEqual(['一二三', '四。']);
  });

  it('keeps closing punctuation with the character before it in a long word', () => {
    expect(wrap('ABCD。', 4, measure)).toEqual(['ABC', 'D。']);
  });

  it('keeps the indentation a source line starts with', () => {
    expect(wrap('    print', 20, measure)).toEqual(['    print']);
  });

  it('keeps Latin words whole and drops the space at the break', () => {
    expect(wrap('hello big world', 9, measure)).toEqual(['hello big', 'world']);
  });

  it('splits a word longer than the line by character', () => {
    expect(wrap('abcdefgh', 3, measure)).toEqual(['abc', 'def', 'gh']);
  });
});
