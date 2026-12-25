/** Block shapes as measured on live chats (2026-12-25). All values are invented. */
import { describe, expect, it } from 'vitest';
import { readContent } from '../../../../src/core/services/claude-message-content';
import type { ClaudeApiContent } from '../../../../src/core/types';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

const text = (value: string): ClaudeApiContent => ({ type: 'text', text: value });
const call = (name: string, input: Record<string, unknown>, extra = {}): ClaudeApiContent => ({
  type: 'tool_use',
  id: 't1',
  name,
  input,
  ...extra,
});
const result = (content: unknown[], extra = {}): ClaudeApiContent => ({
  type: 'tool_result',
  tool_use_id: 't1',
  content,
  ...extra,
});
const markdown = (...blocks: ClaudeApiContent[]): string => readContent(blocks, []).markdown;

describe('readContent', () => {
  it('leaves out reasoning, tool output and calls the page hides', () => {
    expect(
      markdown(
        { type: 'thinking', thinking: 'secret' },
        call('Bash', { command: 'secret' }),
        result([{ type: 'text', text: 'secret' }]),
        text('Answer')
      )
    ).toBe('Answer');
    const hidden = { hidden_in_chat: true, file_deliveries: [{ path: '/x/secret.md' }] };
    expect(markdown(call('SendUserFile', {}, hidden), result([], hidden))).toBe('');
  });

  it('lists the sources of a web search', () => {
    const page = {
      type: 'knowledge',
      title: 'Tulips',
      url: 'https://example.com/tulips',
      metadata: { site_domain: 'example.com', favicon_url: 'https://example.com/i.png' },
    };
    const { webSearches } = readContent(
      [
        call('web_search', { query: 'tulips' }),
        result([page, { ...page, is_missing: true }], { name: 'other_name' }),
        { ...call('WebSearch', { query: 'roses' }), id: 't2' } as ClaudeApiContent,
      ],
      []
    );
    expect(webSearches).toEqual([
      {
        query: 'tulips',
        resultCount: 1,
        results: [
          {
            title: 'Tulips',
            url: 'https://example.com/tulips',
            domain: 'example.com',
          },
        ],
      },
      { query: 'roses' },
    ]);
  });

  it('puts a link after the words that cite a source, never inside one', () => {
    const cite = (end_index: number, site_name: string, url = 'https://example.com/a') => ({
      url,
      end_index,
      metadata: { site_name },
    });
    const cited = (value: string, citations: ReturnType<typeof cite>[]): string =>
      markdown({ type: 'text', text: value, citations });
    expect(cited('One. Two.', [cite(4, 'A'), cite(4, 'A'), cite(9, 'B')])).toBe(
      'One. ([A](<https://example.com/a>)) Two. ([B](<https://example.com/a>))'
    );
    expect(cited('Tulips grow.', [cite(3, 'A')])).toBe(
      'Tulips ([A](<https://example.com/a>)) grow.'
    );
    expect(cited('One.', [cite(4, 'A', 'javascript:alert(1)')])).toBe('One. (A)');
  });

  it('puts the link after the text where it would break the markdown around it', () => {
    const cited = (value: string, end: number): string =>
      markdown({
        type: 'text',
        text: value,
        citations: [{ url: 'https://example.com/a', title: 'Src', end_index: end }],
      });
    const source = '([Src](<https://example.com/a>))';
    for (const value of [
      'See [the docs](https://example.com/docs) now',
      'Run `pnpm install now` first',
      '```\nlet a = 1;\nlet b = 2;\n```',
      '| a | b |\n| - | - |\n| one | two |',
      'So $a + b$ holds',
      'Code:\n\n    let first = second;',
    ]) {
      expect(cited(value, value.length - 8)).toBe(`${value}\n\n${source}`);
    }
    expect(cited('It is 3.14 now', 7)).toBe(`It is 3.14 ${source} now`);
    // A passage that ends with its line break must not take over the next line.
    expect(cited('First.\n\n# Next', 8)).toBe(`First. ${source}\n\n# Next`);
  });

  it('names the files Claude handed over, each once', () => {
    const files = { file_deliveries: [{ path: '/tmp/out/my_plan.pdf' }, { path: 'notes.md' }] };
    const { markdown: said } = readContent(
      [text('Done'), call('SendUserFile', {}), result([], files)],
      ['notes.md']
    );
    expect(said).toBe('Done\n\nAttached: notes.md, my\\_plan.pdf');
  });

  it('shows a drafted message, a picture gallery and a published artifact', () => {
    const variants = [{ label: 'Short', subject: 'Seeds', body: 'Hello,\n\nplease send seeds.' }];
    expect(markdown(call('message_compose_v1', { variants }))).toBe(
      '**Short**\n\n**Seeds**\n\nHello,\n\nplease send seeds.'
    );
    const images = [{ title: 'Red [one]', page_url: 'https://example.com/red', url: 'x' }];
    expect(
      markdown(
        call('image_search', { query: 'tulips' }),
        result([{ type: 'image_gallery', images, spare_images: [{ title: 'Spare' }] }])
      )
    ).toBe('- [Red \\[one\\]](<https://example.com/red>)');
    const address = 'https://claude.ai/code/artifact/00000000-0000-4000-8000-000000000001';
    const published = [{ type: 'text', text: `Published: ${address}.` }];
    const publish = call('mcp__claude-artifacts__publish_files', { files: [] });
    expect(markdown(publish, result(published))).toBe(`[Artifact](<${address}>)`);
    expect(markdown(publish, result(published, { is_error: true }))).toBe('');
  });

  it('escapes file names for the page but not for the raw text', () => {
    const { markdown: escaped, plain } = readContent([], ['my_file.pdf']);
    expect(escaped).toContain('my\\_file.pdf');
    expect(plain).toContain('my_file.pdf');
  });

  it('survives a call without its input', () => {
    const bare = { type: 'tool_use', id: 't1', name: 'web_search' } as unknown as ClaudeApiContent;
    expect(readContent([bare, result([])], []).markdown).toBe('');
  });
});
