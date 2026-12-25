/** LaTeX must reach the exporters as typed: markdown would eat its `\\`, `_` and `*`. */
import { describe, expect, it } from 'vitest';
import { loadMarkdownToSafeHtml } from '../../../../src/core/utils/markdown-to-html';

const render = async (markdown: string): Promise<HTMLElement> => {
  const host = document.createElement('div');
  host.innerHTML = (await loadMarkdownToSafeHtml())(markdown);
  return host;
};
const formulas = async (markdown: string): Promise<(string | null | undefined)[][]> =>
  [...(await render(markdown)).querySelectorAll('[data-math-display]')].map((span) => [
    span.getAttribute('data-math-display'),
    span.textContent,
  ]);

describe('math in markdown', () => {
  it.each([
    ['$$\\begin{matrix} a \\\\ b \\end{matrix}$$', 'block', undefined],
    ['$$\na < b\n\n\\text{for \\$5}\n$$', 'block', '$$a < b\n\n\\text{for \\$5}$$'],
    ['\\[x_1 + x_2\\]', 'block', '$$x_1 + x_2$$'],
    ['Sum $$a_1$$', 'block', '$$a_1$$'],
    ['Set $\\{x\\}$', 'inline', '$\\{x\\}$'],
    ['So \\(x_1\\) and', 'inline', '$x_1$'],
    ['the $n$th term', 'inline', '$n$'],
    ['the $\\{a_i\\}$s are', 'inline', '$\\{a_i\\}$'],
    ['\\[\na_1 \\\\ b\n\\].', 'block', '$$a_1 \\\\ b$$'],
    ['Then $a*b*c$.', 'inline', '$a*b*c$'],
  ])('keeps %j', async (source, display, text) => {
    expect(await formulas(source)).toEqual([[display, text ?? source]]);
  });

  it.each([
    'It costs $5 and $10 today',
    'From $5-$10',
    'Run `echo $HOME and $PATH`',
    '```\n$$x$$\n```',
    'Escaped \\$x\\$ here',
    'Only one $ sign',
    'Set $HOME or `$PATH` first',
    'Copy $SRC/$FILE',
    'Copy ${SRC}/${FILE}',
    'It is $20-a$b',
    'Files: report\\[1\\].pdf',
  ])('leaves %j as text', async (source) => {
    expect(await formulas(source)).toEqual([]);
  });

  it('keeps a paragraph whole around a price', async () => {
    const host = await render('It costs $5\nor $6 - *less*');
    expect(host.querySelectorAll('p')).toHaveLength(1);
    expect(host.querySelector('em')?.textContent).toBe('less');
  });
});
