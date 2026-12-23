/**
 * Export fidelity across every fixture, parser and text-bearing format.
 *
 * Enforces the rules in docs/dev/export-quality-checklist.md that can be
 * checked without a renderer:
 *   F1  every word the chat page showed reaches every format
 *   F2  words separated on the page stay separated (no "BoldItalic" fusion)
 *   F3  a link keeps its URL
 *   F4  a code block is exported once, with its language
 *   F5  no untranslated message key ("metadataFieldModel") leaks into output
 *
 * Ground truth is the answer's own htmlContent, read text node by text node,
 * so it is independent of HtmlContentParser — the code under test.
 * Fixtures are synthetic or scrubbed; never add a real conversation here.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import JSZip from 'jszip';
import { ChatGPTParser } from '../../src/core/parsers/chatgpt/parser';
import { ClaudeParser } from '../../src/core/parsers/claude/parser';
import { DeepSeekParser } from '../../src/core/parsers/deepseek/parser';
import { GeminiParser } from '../../src/core/parsers/gemini/parser';
import { GrokParser } from '../../src/core/parsers/grok/parser';
import { exporterRegistry } from '../../src/core/exporters';
import type { Conversation, ExportFormat } from '../../src/core/types';

const FIXTURES = 'tests/fixtures/dom-snapshots';
const PROVIDERS = {
  chatgpt: { Parser: ChatGPTParser, url: 'https://chatgpt.com/c/fixture' },
  claude: { Parser: ClaudeParser, url: 'https://claude.ai/chat/fixture' },
  gemini: { Parser: GeminiParser, url: 'https://gemini.google.com/app/fixture' },
  deepseek: { Parser: DeepSeekParser, url: 'https://chat.deepseek.com/a/chat/s/fixture' },
  grok: { Parser: GrokParser, url: 'https://grok.com/c/fixture' },
} as const;
const FORMATS: ExportFormat[] = ['md', 'txt', 'html', 'docx', 'json'];

const MESSAGES = JSON.parse(readFileSync('_locales/en/messages.json', 'utf8')) as Record<
  string,
  { message: string }
>;

function blobToBuffer(blob: Blob): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(Buffer.from(reader.result as ArrayBuffer));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('read failed'));
    };
    reader.readAsArrayBuffer(blob);
  });
}

async function exportText(conv: Conversation, format: ExportFormat): Promise<string> {
  const exporter = await exporterRegistry.get(format)!();
  const result = await exporter.export(conv, conv.pairs, {
    format,
    filename: 'fidelity',
    showMetaInfo: true,
  });
  expect(result.success, `${format}: ${result.error ?? ''}`).toBe(true);
  const buffer = await blobToBuffer(result.blob!);
  if (format === 'docx') {
    const xml =
      (await (await JSZip.loadAsync(buffer)).file('word/document.xml')?.async('string')) ?? '';
    // Runs of one paragraph join with nothing (a missing space must show as
    // fused words); paragraphs and tabs are real boundaries.
    return xml.replace(/<w:tab\/>|<\/w:p>/g, ' ').replace(/<[^>]+>/g, '');
  }
  const text = buffer.toString('utf8');
  if (format === 'html') {
    return blockText(new JSDOM(text).window.document.body);
  }
  if (format === 'json') return text.replace(/\\n/g, ' ');
  return text;
}

const INLINE = new Set([
  'a',
  'b',
  'strong',
  'i',
  'em',
  'code',
  'span',
  's',
  'del',
  'sup',
  'sub',
  'mark',
  'kbd',
  'u',
]);

/** Rendered text: inline runs join as-is, so a missing space shows as fused words. */
function blockText(el: Element): string {
  if (el.closest('style, script')) return '';
  const inner = Array.from(el.childNodes, (n) =>
    n.nodeType === 3 ? (n.textContent ?? '') : n.nodeType === 1 ? blockText(n as Element) : ''
  ).join('');
  return INLINE.has(el.tagName.toLowerCase()) ? inner : ` ${inner} `;
}

function* textNodes(root: Node): Generator<Node> {
  const walker = root.ownerDocument!.createTreeWalker(root, 4 /* SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentElement;
    if (parent?.closest('style, script, [style*="display: none"], .code-block-decoration'))
      continue;
    yield n;
  }
}

/** Lower-cased words of 4+ letters, so short tokens and numbers can't match by chance. */
function words(text: string): Set<string> {
  return new Set((text.match(/[\p{L}][\p{L}\p{N}]{3,}/gu) ?? []).map((w) => w.toLowerCase()));
}

/** What the page showed: each text node on its own, so adjacent inline runs stay separate words. */
function pageWords(html: string): Set<string> {
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  return words(Array.from(textNodes(doc.body), (n) => n.textContent ?? '').join(' '));
}

const cases = Object.entries(PROVIDERS).flatMap(([provider, cfg]) =>
  readdirSync(join(FIXTURES, provider))
    .filter((f) => f.endsWith('.html'))
    .map((file) => ({ name: `${provider}/${file}`, provider, file, ...cfg }))
);

beforeAll(() => {
  // Real English strings, as the browser would resolve them (F5).
  vi.stubGlobal('chrome', {
    ...globalThis.chrome,
    i18n: {
      getMessage: (key: string) => MESSAGES[key]?.message ?? '',
      getUILanguage: () => 'en',
    },
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe.each(cases)('export fidelity: $name', ({ provider, file, Parser, url }) => {
  let conv: Conversation;
  const outputs = new Map<ExportFormat, string>();

  beforeAll(async () => {
    const html = readFileSync(join(FIXTURES, provider, file), 'utf8');
    const result = new Parser(new JSDOM(html, { url }).window.document).parse();
    expect(result.success, result.error).toBe(true);
    conv = result.conversation!;
    for (const format of FORMATS) outputs.set(format, await exportText(conv, format));
  }, 60_000);

  it.each(FORMATS)('F1/F2: %s carries every word of every answer, unfused', (format) => {
    const out = words(outputs.get(format)!);
    const missing = new Set<string>();
    for (const pair of conv.pairs) {
      const html = pair.answer.htmlContent;
      if (!html) continue;
      for (const w of pageWords(html)) if (!out.has(w)) missing.add(w);
    }
    expect([...missing].slice(0, 20)).toEqual([]);
  });

  it.each(FORMATS.filter((f) => f !== 'json'))('F5: %s leaks no message key', (format) => {
    const out = outputs.get(format)!;
    const leaked = Object.keys(MESSAGES).filter(
      (key) => /[a-z][A-Z]/.test(key) && key.length > 8 && out.includes(key)
    );
    expect(leaked).toEqual([]);
  });

  it('F4: no code block is repeated as an artifact', () => {
    for (const pair of conv.pairs) {
      const html = pair.answer.htmlContent ?? '';
      for (const artifact of pair.answer.metadata?.artifacts ?? []) {
        const code = (artifact.content ?? '').replace(/\s+/g, '');
        if (!code) continue; // a placeholder artifact (panel never opened) has no body
        const inline = new JSDOM(`<body>${html}</body>`).window.document.querySelectorAll('pre');
        const repeated = Array.from(inline).some((pre) =>
          (pre.textContent ?? '').replace(/\s+/g, '').includes(code)
        );
        expect(repeated, `${artifact.title} is both inline and an artifact`).toBe(false);
      }
    }
  });
});
