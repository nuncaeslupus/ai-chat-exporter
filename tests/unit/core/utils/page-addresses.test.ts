import { expect, it } from 'vitest';
import { withPageAddresses } from '../../../../src/core/utils/page-addresses';
import { createTestQAPair } from '../../../utils/exporter-helpers';

it.each([
  [
    '<a href="/docs/setup?a=1&amp;b=2">x</a>',
    '<a href="https://claude.ai/docs/setup?a=1&amp;b=2">x</a>',
  ],
  [
    '<a class="y" href="#install">x</a>',
    '<a class="y" href="https://claude.ai/chat/1#install">x</a>',
  ],
  ['<img alt="p" src="//example.com/a.png">', '<img alt="p" src="https://example.com/a.png">'],
  ['<a href="mailto:a@example.com">x</a>', '<a href="mailto:a@example.com">x</a>'],
  ['<img src="data:image/png;base64,AA">', '<img src="data:image/png;base64,AA">'],
  ['<code>&lt;a href="/x"&gt;</code>', '<code>&lt;a href="/x"&gt;</code>'],
])('completes the addresses of %s', (htmlContent, expected) => {
  const pair = createTestQAPair(0, 'Q', 'A');
  const answer = { ...pair.answer, htmlContent };
  const [done] = withPageAddresses([{ ...pair, answer }], 'https://claude.ai/chat/1');
  expect(done!.answer.htmlContent).toBe(expected);
});
