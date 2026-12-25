/**
 * Every format applies the same address check to links: a web or mail address
 * stays a link, any other scheme leaves only the link's text.
 */

import { describe, it, expect } from 'vitest';
import type { Conversation, ExportFormat, QAPair } from '../../../../src/core/types';
import { exporterRegistry } from '../../../../src/core/exporters';
import { HtmlContentParser } from '../../../../src/core/services/html-content-parser';
import { extractDocxEntry } from '../../../utils/docx-helpers';
import { createTestConversation, createTestQAPair } from '../../../utils/exporter-helpers';

const SCHEMES = [
  'javascript:run(1)',
  'java\tscript:run(1)',
  'data:text/html,run(1)',
  'file:///run(1)',
];
const REFUSED = /javascript:|java\s*script:|data:text|file:\/|run\(1/;

function conversation(): Conversation {
  const pair: QAPair = createTestQAPair(0, 'Question', 'Answer');
  pair.answer.htmlContent =
    '<p>See <a href="https://good.example/page">good link</a>.</p>' +
    SCHEMES.map((url, i) => `<p>Then <a href="${url}">odd link ${i}</a> here.</p>`).join('');
  pair.answer.metadata = {
    webSearches: [
      {
        query: 'q',
        results: [
          { title: 'Good source', url: 'https://good.example/source' },
          { title: 'Odd source', url: 'javascript:run(1)' },
        ],
      },
    ],
  };
  return createTestConversation([pair]);
}

async function exported(format: ExportFormat, conv: Conversation): Promise<string> {
  const exporter = await exporterRegistry.get(format)!();
  const result = await exporter.export(conv, conv.pairs, {
    format,
    filename: 'links',
    showMetaInfo: false,
  });
  expect(result.error).toBeUndefined();
  if (format === 'docx') return extractDocxEntry(result.blob!, 'word/document.xml');
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as string);
    };
    reader.readAsText(result.blob!, format === 'pdf' ? 'latin1' : 'utf-8');
  });
}

describe('link addresses in every format', () => {
  it.each<ExportFormat>(['pdf', 'docx', 'md', 'html', 'txt', 'json'])(
    '%s keeps web links and gives other schemes as plain text',
    async (format) => {
      const conv = conversation();
      // PDF, Word and plain text print a source's address as text, never as a link.
      if (['pdf', 'docx', 'txt'].includes(format)) delete conv.pairs[0]!.answer.metadata;
      const output = await exported(format, conv);

      expect(output).toContain('https://good.example/page');
      expect(output).not.toMatch(REFUSED);
      if (format !== 'pdf') expect(output).toContain('odd link 3');
    }
  );

  it('md lists a source with a refused address by its title', async () => {
    const output = await exported('md', conversation());
    expect(output).toContain('[Good source](https://good.example/source)');
    expect(output).toContain('- Odd source');
  });

  it('md and json name a clip but not its refused address', async () => {
    const conv = conversation();
    const answer = conv.pairs[0]!.answer;
    answer.metadata = {
      media: [
        { kind: 'video', src: 'javascript:run(1)', alt: 'Odd clip' },
        { kind: 'video', src: 'https://good.example/clip.mp4', alt: 'Good clip' },
      ],
    };
    const md = await exported('md', conv);
    expect(md).toContain('Odd clip');
    expect(md).toContain('(https://good.example/clip.mp4)');
    expect(md).not.toMatch(REFUSED);

    const json = await exported('json', conv);
    expect(json).toContain('Odd clip');
    expect(json).toContain('https://good.example/clip.mp4');
    expect(json).not.toMatch(REFUSED);
  });

  it('json keeps a picture that is held in the file itself', async () => {
    const conv = conversation();
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    conv.pairs[0]!.answer.metadata = { media: [{ kind: 'image', src }] };
    expect(await exported('json', conv)).toContain(src);
  });

  it('a linked picture keeps no refused address', () => {
    const [block] = HtmlContentParser.parse(
      '<div><a href="javascript:run(1)"><img src="https://good.example/a.png" alt="A"></a></div>'
    );
    expect(block).toMatchObject({ type: 'image' });
    expect(block).not.toHaveProperty('linkUrl');
  });
});
