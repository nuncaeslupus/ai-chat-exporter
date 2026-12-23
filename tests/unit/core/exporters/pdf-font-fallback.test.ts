/**
 * R-2c: the PDF draws scripts the embedded faces lack (CJK, Cyrillic, Greek,
 * Latin Extended, Devanagari) with the fallback slices shipped under fonts/pdf/, using the
 * real jsPDF so wrapping and glyph embedding are exercised end to end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import type { Conversation, QAPair } from '../../../../src/core/types';
import { PdfExporter } from '../../../../src/core/exporters/pdf-exporter';
import { wrap } from '../../../../src/core/exporters/pdf-font-fallback';
import {
  applyLanguagePreference,
  getMessage,
  resetLanguageOverride,
} from '../../../../src/shared/i18n';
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

/** UTF-16BE hex with a byte-order mark, as a PDF text string. */
const utf16 = (text: string) =>
  `FEFF${[...Array(text.length).keys()].map((i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('')}`;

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
      const path = url.replace('ext://', '');
      const file = path.startsWith('_locales/')
        ? resolve(__dirname, '../../../..', path)
        : resolve(FONTS, path);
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
    resetLanguageOverride();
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

  it('draws Hindi and tags it with the text as written', async () => {
    const { conversation, pairs } = conversationWith('Hello हिन्दी <b>क्षत्रिय</b> 👨‍👩‍👧 end');
    const result = await new PdfExporter().export(conversation, pairs, {
      format: 'pdf',
      filename: 'hindi',
      showMetaInfo: false,
    });
    expect(result.warning).toBeUndefined();
    const pdf = Buffer.from(await result.blob!.arrayBuffer()).toString('latin1');
    expect(pdf).toContain('/FontName /devanagari');
    expect(pdf).toContain(`/ActualText <${utf16('हिन्दी')}>`);
    expect(pdf).toContain(`/ActualText <${utf16('क्षत्रिय')}>`);
    // No private-use character is reported as text (ToUnicode).
    expect(pdf).not.toMatch(/<[0-9a-f]{4}><(?:e[0-9a-f]{3}|f[0-8][0-9a-f]{2})>/);
  });

  it.each(['hi', 'ja', 'uk'] as const)(
    'draws its own labels in the interface language (%s) when the chat is in English',
    async (locale) => {
      await applyLanguagePreference(locale);
      const { conversation, pairs } = conversationWith('Plain English');
      conversation.title = 'English title';
      const result = await new PdfExporter().export(conversation, pairs, {
        format: 'pdf',
        filename: 'labels',
        showMetaInfo: true,
      });
      expect(result.success).toBe(true);
      expect(result.warning).toBeUndefined();
      const pdf = Buffer.from(await result.blob!.arrayBuffer()).toString('latin1');
      const label = getMessage('metadataFieldPlatform');
      expect(label).not.toMatch(/^[\x20-\x7e]*$/);
      if (locale === 'hi') {
        expect(pdf).toContain(`/ActualText <${utf16(label)}>`);
      } else {
        // Drawn through jsPDF, which records each character it drew (ToUnicode).
        for (const char of label) expect(pdf).toContain(`><${utf16(char).slice(4)}>`);
      }
    }
  );

  it('keeps the Chinese faces for a Chinese chat saved from a Japanese interface', async () => {
    await applyLanguagePreference('ja');
    const { conversation, pairs } = conversationWith('这是中文');
    const result = await new PdfExporter().export(conversation, pairs, {
      format: 'pdf',
      filename: 'chinese',
      showMetaInfo: false,
    });
    const pdf = Buffer.from(await result.blob!.arrayBuffer()).toString('latin1');
    // The index says which slice of each language has 中.
    const index = JSON.parse(readFileSync(resolve(FONTS, 'index.json'), 'utf-8')) as {
      faces: { id: string; group: string; ranges: [number, number][] }[];
    };
    const sliceOf = (group: string) =>
      index.faces.find(
        (f) => f.group === group && f.ranges.some(([a, b]) => a <= 0x4e2d && 0x4e2d <= b)
      )?.id;
    expect(pdf).toContain(`/FontName /${String(sliceOf('cjk-sc'))}\n`);
  });

  it('still draws the other scripts when the Devanagari font cannot be read', async () => {
    const working = globalThis.fetch as unknown as (url: string) => Promise<Response>;
    vi.stubGlobal('fetch', (url: string) =>
      url.includes('devanagari') ? Promise.reject(new Error('gone')) : working(url)
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { conversation, pairs } = conversationWith('हिन्दी Привіт');
    const result = await new PdfExporter().export(conversation, pairs, {
      format: 'pdf',
      filename: 'partial',
      showMetaInfo: false,
    });
    warn.mockRestore();
    expect(result.warning).toBe(WARNING_KEYS.PDF_UNSUPPORTED_SCRIPT);
    const pdf = Buffer.from(await result.blob!.arrayBuffer()).toString('latin1');
    expect(pdf).toContain('/FontName /body-cyrillic');
    expect(pdf).not.toContain('/FontName /devanagari');
  });

  it('keeps the warning for scripts with no font (Arabic)', async () => {
    const { conversation, pairs } = conversationWith('مرحبا');
    const result = await new PdfExporter().export(conversation, pairs, {
      format: 'pdf',
      filename: 'arabic',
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

  it('never breaks inside a Devanagari cluster', () => {
    expect(wrap('क्षत्रियकि', 5, measure)).toEqual(['क्ष', 'त्रिय', 'कि']);
  });

  it('splits a word longer than the line by character', () => {
    expect(wrap('abcdefgh', 3, measure)).toEqual(['abc', 'def', 'gh']);
  });
});
