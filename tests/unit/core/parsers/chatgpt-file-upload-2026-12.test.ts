/**
 * Live check 2026-12-31: pictures and files sent with a ChatGPT question sit
 * beside its message unit, and exports left them out. Fixture is synthetic.
 */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'fs';
import { ChatGPTParser } from '../../../../src/core/parsers/chatgpt/parser';
import { exporterRegistry } from '../../../../src/core/exporters';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

const parse = (edit: (html: string) => string = (html) => html) =>
  new ChatGPTParser(
    new JSDOM(
      edit(readFileSync('tests/fixtures/dom-snapshots/chatgpt/file-upload-2026-12.html', 'utf8')),
      { url: 'https://chatgpt.com/c/x' }
    ).window.document
  ).parse();

describe('ChatGPT 2026-12 uploads', () => {
  it('keeps the picture and names the file', () => {
    const { question } = parse().conversation!.pairs[0]!;
    expect(question.content).toMatch(
      /^Describe the picture and the rules\.\n\n\[.*teapot-rules\.txt/
    );
    expect(question.htmlContent).toContain('teapot-rules.txt');
    expect(question.metadata?.images).toEqual([
      { src: expect.stringMatching(/^data:image/) as string, alt: 'purple-moon.webp' },
    ]);
    expect(question.content).not.toMatch(/Copy|Edit|Document/);
  });

  it('exports a question that is only a picture, without a warning', () => {
    const { conversation, warnings } = parse();
    const { question } = conversation!.pairs[1]!;
    expect(question.content).toContain('yellow-cheese.webp');
    expect(question.metadata?.images).toHaveLength(1);
    expect(warnings ?? []).toEqual([]);
  });

  it('names a picture whose address cannot be read', () => {
    const { question } = parse((html) =>
      html.replaceAll('data:image/png;base64,iVBORw0KGgo=', 'blob:https://chatgpt.com/x')
    ).conversation!.pairs[1]!;
    expect(question.content).toContain('yellow-cheese.webp');
    expect(question.metadata?.images).toBeUndefined();
  });

  it('reads the open chat title from the sidebar while the page title is generic', () => {
    expect(parse().conversation!.title).toBe('Moon and teapot');
  });

  it('keeps the cited file apart from the sentence', () => {
    expect(parse().conversation!.pairs[0]!.answer.content).not.toContain('hat.teapot');
  });

  it('puts the picture and the file name in the Markdown and HTML files', async () => {
    const conversation = parse().conversation!;
    for (const format of ['md', 'html'] as const) {
      const exporter = await exporterRegistry.get(format)!();
      const { blob } = await exporter.export(conversation, conversation.pairs, {
        format,
        filename: 'x',
        showMetaInfo: true,
      });
      const text = await new Promise<string>((done) => {
        const reader = new FileReader();
        reader.onload = () => {
          done(reader.result as string);
        };
        reader.readAsText(blob!);
      });
      expect(text.split('data:image/png;base64,iVBORw0KGgo=')).toHaveLength(3);
      expect(text).toContain('teapot-rules.txt');
    }
  });
});
