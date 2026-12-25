/**
 * `marked` is one object for the whole tab: a renderer added to it stays, and
 * the next one is stacked on top. Every renderer must use an instance of its own.
 */
import { readFileSync, readdirSync } from 'fs';
import { marked } from 'marked';
import { expect, it } from 'vitest';
import { loadMarkdownRenderer } from '../../../../src/core/exporters/code-highlight';

it('leaves the shared marked as it was', async () => {
  const markdown = '```js\na\n```\n~one~';
  const before = marked.parse(markdown);
  const render = await loadMarkdownRenderer(null, (code) => `[${code}]`);
  expect(render?.(markdown)).toContain('[a]');
  expect(marked.parse(markdown)).toBe(before);
});

it('is not used anywhere in the extension', () => {
  const users = readdirSync('src', { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => readFileSync(`src/${file}`, 'utf-8'))
    .filter((source) => source.includes("import('marked')"));
  expect(users.length).toBeGreaterThan(0);
  for (const source of users) {
    expect(source).toContain('new Marked(');
    expect(source).not.toMatch(/\{\s*marked\b/);
  }
});
