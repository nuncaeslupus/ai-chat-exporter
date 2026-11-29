/**
 * lo-2478: artifact type x export format completeness matrix.
 *
 * Claude artifacts were reaching the export with no `content` at all (the
 * parser matched a wrapper class that no longer exists, and never read the
 * side panel where the body lives). Every exporter except JSON filters on
 * `artifact.content`, so the whole artifact rendered nowhere.
 *
 * With the parser fixed, the remaining risk is per-type: `structured-md`
 * branches on `type`/`language` three ways, and a type that falls off the end
 * of one of those branches is a silent drop in exactly one format -- the
 * failure shape PR #112's matrix work found four of. This drives every type
 * the Claude parser can now emit through all six registered formats.
 */

import { describe, it, expect, vi } from 'vitest';
import type { Artifact, Conversation, ExportOptions, QAPair } from '../../../../src/core/types';
import { StructuredMarkdownExporter } from '../../../../src/core/exporters/structured-md-exporter';
import { TextExporter } from '../../../../src/core/exporters/txt-exporter';
import { JsonExporter } from '../../../../src/core/exporters/json-exporter';
import { PdfExporter } from '../../../../src/core/exporters/pdf-exporter';
import { DocxExporter } from '../../../../src/core/exporters/docx-exporter';
import { HtmlExporter } from '../../../../src/core/exporters/html-exporter';
import { blobToText } from '../../../utils/exporter-helpers';
import { extractDocxEntry } from '../../../utils/docx-helpers';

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
    addImage(...args: unknown[]) {
      this.record('addImage', args);
    }
    setPage(...args: unknown[]) {
      this.record('setPage', args);
    }
    getNumberOfPages() {
      return 1;
    }
    splitTextToSize(text: string) {
      return [text];
    }
    addFileToVFS(...args: unknown[]) {
      this.record('addFileToVFS', args);
    }
    addFont(...args: unknown[]) {
      this.record('addFont', args);
    }
    getTextWidth(text: string) {
      // Enough for layout maths; real jsPDF measures the font.
      return text.length * 2;
    }
    output(type: string) {
      this.record('output', [type]);
      return new Blob(['%PDF-mock'], { type: 'application/pdf' });
    }
  }

  const instances: InstanceType<typeof MockJsPDF>[] = [];
  return { instances, MockJsPDF };
});

vi.mock('jspdf', () => ({ jsPDF: MockJsPDF }));

/**
 * One artifact per shape `resolveArtifactType` can produce. Bodies are plain
 * ASCII sentences on purpose: HTML escapes its artifact bodies and the SVG
 * branch of the markdown exporter base64-encodes them, so a marker made of
 * markup would not survive verbatim in every format and the assertion would be
 * testing the escaper rather than the drop.
 */
const ARTIFACTS: Artifact[] = [
  {
    type: 'document',
    typeLabel: 'Document · MD',
    language: 'markdown',
    title: 'Tide explainer',
    content: 'BODY-DOCUMENT explaining how to read the columns.',
  },
  {
    type: 'react',
    typeLabel: 'Code · JSX',
    language: 'react',
    title: 'Tide helper',
    content: 'BODY-REACT rendering the tide picker.',
  },
  {
    type: 'image',
    typeLabel: 'Image · SVG',
    language: 'svg',
    title: 'Tide curve',
    content: 'BODY-IMAGE drawing of a tide curve.',
  },
  {
    type: 'diagram',
    typeLabel: 'Diagram · Mermaid',
    language: 'mermaid',
    title: 'Tide states',
    content: 'BODY-DIAGRAM of the four tide states.',
  },
  {
    type: 'code',
    typeLabel: 'Code · HTML',
    language: 'html',
    title: 'Tide page',
    content: 'BODY-CODE markup for the standalone page.',
  },
];

const pairs: QAPair[] = [
  {
    id: 'p1',
    index: 0,
    selected: true,
    question: {
      id: 'q1',
      role: 'user',
      content: 'Give me every kind of artifact.',
      timestamp: new Date('2025-01-01T00:00:00Z'),
    },
    answer: {
      id: 'a1',
      role: 'assistant',
      content: 'Here they are.',
      timestamp: new Date('2025-01-01T00:00:01Z'),
      metadata: { artifacts: ARTIFACTS },
    },
  },
] as unknown as QAPair[];

const conversation: Conversation = {
  id: 'c1',
  title: 'Artifact types',
  platform: 'claude',
  url: 'https://claude.ai/chat/1',
  exportedAt: new Date('2025-01-01T00:00:00Z'),
  pairs,
} as unknown as Conversation;

const options: ExportOptions = {
  format: 'md',
  filename: 'test',
  showMetaInfo: false,
};

/** Every artifact must contribute both its title and its body to the output. */
/**
 * Strip tags so an assertion sees what the reader sees.
 *
 * R-8 splits code into one span per highlighted token, so an artifact body is no
 * longer a contiguous substring of the markup — searching the raw HTML for it
 * silently stopped matching.
 */
function visibleText(rendered: string): string {
  return rendered
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function expectEveryArtifact(rendered: string): void {
  const text = visibleText(rendered);
  for (const artifact of ARTIFACTS) {
    expect(rendered.includes(artifact.title) || text.includes(artifact.title)).toBe(true);
    expect(rendered.includes(artifact.content!) || text.includes(artifact.content!)).toBe(true);
  }
}

describe('every Claude artifact type survives export in all six formats', () => {
  it('md: renders every type', async () => {
    const result = await new StructuredMarkdownExporter().export(conversation, pairs, {
      ...options,
      format: 'md',
    });
    expectEveryArtifact(await blobToText(result.blob!));
  });

  it('txt: renders every type', async () => {
    const result = await new TextExporter().export(conversation, pairs, {
      ...options,
      format: 'txt',
    });
    expectEveryArtifact(await blobToText(result.blob!));
  });

  it('html: renders every type', async () => {
    const result = await new HtmlExporter().export(conversation, pairs, {
      ...options,
      format: 'html',
    });
    expectEveryArtifact(await blobToText(result.blob!));
  });

  it('docx: renders every type', async () => {
    const result = await new DocxExporter().export(conversation, pairs, {
      ...options,
      format: 'docx',
    });
    expectEveryArtifact(await extractDocxEntry(result.blob!, 'word/document.xml'));
  });

  it('pdf: renders every type', async () => {
    instances.length = 0;
    const result = await new PdfExporter().export(conversation, pairs, {
      ...options,
      format: 'pdf',
    });
    expect(result.success).toBe(true);

    const drawn = instances
      .flatMap((doc) => doc.calls.filter((c) => c.method === 'text'))
      .map((c) => String(c.args[0]))
      .join('\n');
    expectEveryArtifact(drawn);
  });

  it('json: keeps every artifact field verbatim', async () => {
    const result = await new JsonExporter().export(conversation, pairs, {
      ...options,
      format: 'json',
    });
    const parsed = JSON.parse(await blobToText(result.blob!)) as {
      pairs: { answer: { metadata: { artifacts: Artifact[] } } }[];
    };
    expect(parsed.pairs[0]!.answer.metadata.artifacts).toEqual(ARTIFACTS);
  });
});

/**
 * A-1: `language === 'markdown'` alone must never make an artifact prose.
 *
 * Only `type: 'document'` is prose (a deep-research report, a written
 * document) and must be RENDERED -- its `##` heading marker and `-` list
 * dash consumed by the renderer, with the underlying text reaching the
 * reader as a real heading / list item. A `type: 'code'` artifact whose
 * `language` happens to be `'markdown'` (e.g. "show me the raw markdown for
 * this table") is source and must stay a code block -- its markers surviving
 * literally in the output.
 *
 * txt and json are excluded on purpose (see claude-artifact-types-formats
 * above): txt has no rendering at all, and json stays lossless.
 */
describe('markdown-language code artifact stays code, document artifact renders as prose', () => {
  const markdownCodeArtifact: Artifact = {
    type: 'code',
    typeLabel: 'Code · Markdown',
    language: 'markdown',
    title: 'Raw markdown source',
    content: '## Not a heading\n\n- Not a list item',
  };

  const proseDocumentArtifact: Artifact = {
    type: 'document',
    typeLabel: 'Document · MD',
    language: 'markdown',
    title: 'Rendered report',
    content: '## Report heading\n\n- Report list item',
  };

  const distinctionPairs: QAPair[] = [
    {
      id: 'p2',
      index: 0,
      selected: true,
      question: {
        id: 'q2',
        role: 'user',
        content: 'Show me both kinds of markdown artifact.',
        timestamp: new Date('2025-01-01T00:00:00Z'),
      },
      answer: {
        id: 'a2',
        role: 'assistant',
        content: 'Here they are.',
        timestamp: new Date('2025-01-01T00:00:01Z'),
        metadata: { artifacts: [markdownCodeArtifact, proseDocumentArtifact] },
      },
    },
  ] as unknown as QAPair[];

  const distinctionConversation: Conversation = {
    id: 'c2',
    title: 'Markdown artifact distinction',
    platform: 'claude',
    url: 'https://claude.ai/chat/2',
    exportedAt: new Date('2025-01-01T00:00:00Z'),
    pairs: distinctionPairs,
  } as unknown as Conversation;

  /** The code artifact's markdown source must survive literally, unparsed. */
  function expectCodeArtifactStaysLiteral(rendered: string): void {
    expect(rendered.includes('## Not a heading')).toBe(true);
  }

  /** The document artifact must be rendered: markers gone, text remains. */
  function expectDocumentArtifactIsRendered(rendered: string): void {
    const text = visibleText(rendered);
    expect(rendered.includes('## Report heading')).toBe(false);
    expect(text.includes('## Report heading')).toBe(false);
    expect(text.includes('Report heading')).toBe(true);
    expect(text.includes('Report list item')).toBe(true);
  }

  it('html: code stays code, document is rendered', async () => {
    const result = await new HtmlExporter().export(distinctionConversation, distinctionPairs, {
      ...options,
      format: 'html',
    });
    const rendered = await blobToText(result.blob!);
    expectCodeArtifactStaysLiteral(rendered);
    expectDocumentArtifactIsRendered(rendered);
  });

  it('md: code stays code, document passes through as markdown', async () => {
    const result = await new StructuredMarkdownExporter().export(
      distinctionConversation,
      distinctionPairs,
      { ...options, format: 'md' }
    );
    const rendered = await blobToText(result.blob!);
    expectCodeArtifactStaysLiteral(rendered);
    // md IS the format the document artifact's markdown is written in, so its
    // source passes through verbatim too -- that is correct for this format.
    expect(rendered.includes('## Report heading')).toBe(true);
  });

  it('docx: code stays code, document is rendered', async () => {
    const result = await new DocxExporter().export(distinctionConversation, distinctionPairs, {
      ...options,
      format: 'docx',
    });
    const rendered = await extractDocxEntry(result.blob!, 'word/document.xml');
    expectCodeArtifactStaysLiteral(rendered);
    expectDocumentArtifactIsRendered(rendered);
  });

  it('pdf: code stays code, document is rendered', async () => {
    instances.length = 0;
    const result = await new PdfExporter().export(distinctionConversation, distinctionPairs, {
      ...options,
      format: 'pdf',
    });
    expect(result.success).toBe(true);

    const drawn = instances
      .flatMap((doc) => doc.calls.filter((c) => c.method === 'text'))
      .map((c) => String(c.args[0]))
      .join('\n');
    expectCodeArtifactStaysLiteral(drawn);
    expectDocumentArtifactIsRendered(drawn);
  });
});

/**
 * D-30: txt wraps a `document` artifact's prose to the same 72-column width
 * as the rest of the export, but a `code` artifact's content must survive
 * byte-identical -- hard-wrapping source would corrupt it.
 */
describe('D-30: txt wraps prose artifact content, leaves code artifacts byte-exact', () => {
  const longSentence =
    'This deep research report walks through every finding in enough detail that the paragraph runs well past seventy two columns on its own.';
  const longCodeLine =
    'x = "a very very very very very very very very very long line of source code"';

  function pairWithArtifact(artifact: Artifact): QAPair {
    return {
      id: 'p3',
      index: 0,
      selected: true,
      question: {
        id: 'q3',
        role: 'user',
        content: 'Give me the artifact.',
        timestamp: new Date('2025-01-01T00:00:00Z'),
      },
      answer: {
        id: 'a3',
        role: 'assistant',
        content: 'Here it is.',
        timestamp: new Date('2025-01-01T00:00:01Z'),
        metadata: { artifacts: [artifact] },
      },
    } as unknown as QAPair;
  }

  function conversationWithPair(pair: QAPair): Conversation {
    return {
      id: 'c3',
      title: 'Artifact wrapping',
      platform: 'claude',
      url: 'https://claude.ai/chat/3',
      exportedAt: new Date('2025-01-01T00:00:00Z'),
      pairs: [pair],
    } as unknown as Conversation;
  }

  it('wraps a document artifact prose to 72 columns but leaves its fenced code untouched', async () => {
    const proseArtifact: Artifact = {
      type: 'document',
      typeLabel: 'Document · MD',
      title: 'Long report',
      content: `${longSentence}\n\n` + '```python\n' + `${longCodeLine}\n` + '```\n',
    };
    const pair = pairWithArtifact(proseArtifact);
    const result = await new TextExporter().export(conversationWithPair(pair), [pair], {
      ...options,
      format: 'txt',
    });
    const text = await blobToText(result.blob!);

    // The fenced code line inside the prose artifact survives byte-exact.
    expect(text).toContain(longCodeLine);

    // No line outside that fence exceeds 72 columns.
    const tooLong = text
      .split('\n')
      .filter((l) => l !== longCodeLine)
      .filter((l) => l.length > 72);
    expect(tooLong).toEqual([]);
  });

  it('leaves a code artifact byte-identical to its input', async () => {
    const codeArtifact: Artifact = {
      type: 'code',
      typeLabel: 'Code · Python',
      language: 'python',
      title: 'Long script',
      content: `${longCodeLine}\n${longSentence}`,
    };
    const pair = pairWithArtifact(codeArtifact);
    const result = await new TextExporter().export(conversationWithPair(pair), [pair], {
      ...options,
      format: 'txt',
    });
    const text = await blobToText(result.blob!);
    expect(text).toContain(codeArtifact.content!);
  });
});
