import { describe, it, expect, vi, beforeEach } from 'vitest';
import { inlineImages } from '../../../../src/core/utils/inline-images';
import { createTestQAPair } from '../../../utils/exporter-helpers';

const load = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/core/utils/image-loader', () => ({ loadImagesParallel: load }));

const pairWith = (htmlContent: string) => {
  const pair = createTestQAPair(0, 'Draw a tavern', 'Here');
  return { ...pair, answer: { ...pair.answer, htmlContent } };
};

describe('inlineImages', () => {
  beforeEach(() => {
    load.mockReset();
    load.mockResolvedValue(
      new Map([
        ['blob:a', { dataUrl: 'data:image/png;base64,AAAA' }],
        ['blob:gone', null],
      ])
    );
  });

  it('puts the picture in the text, and leaves other addresses alone', async () => {
    const html =
      '<img class="x" src="blob:a" alt="One"><img src="blob:gone"><img src="https://e.com/p.png">';
    const [pair] = await inlineImages([pairWith(html)], 'md');
    expect(pair!.answer.htmlContent).toBe(
      '<img class="x" src="data:image/png;base64,AAAA" alt="One"><img src="blob:gone"><img src="https://e.com/p.png">'
    );
    expect(load).toHaveBeenCalledWith(['blob:a', 'blob:gone']);
  });

  it('loads nothing for formats that hold no pictures in the text', async () => {
    const pairs = [pairWith('<img src="blob:a">')];
    expect(await inlineImages(pairs, 'json')).toBe(pairs);
    expect(load).not.toHaveBeenCalled();
  });

  it.each(['md', 'html', 'json'] as const)(
    'puts a picture only the signed-in user can open in the %s file',
    async (format) => {
      const src = 'https://claude.ai/api/org/files/f1/preview';
      load.mockResolvedValue(new Map([[src, { dataUrl: 'data:image/png;base64,AAAA' }]]));
      const pair = createTestQAPair(0, 'Look', 'Here');
      const other = { src: 'https://e.com/p.png' };
      const question = { ...pair.question, metadata: { images: [{ src, alt: 'Cat' }, other] } };
      const [ready] = await inlineImages([{ ...pair, question }], format);
      expect(ready!.question.metadata?.images).toEqual([
        { src: 'data:image/png;base64,AAAA', alt: 'Cat' },
        other,
      ]);
      expect(load).toHaveBeenCalledWith([src]);
    }
  );

  it('puts every picture in the text when another page builds the file', async () => {
    const src = 'https://e.com/p.png?a=1&b=2';
    load.mockResolvedValue(new Map([[src, { dataUrl: 'data:image/png;base64,AAAA' }]]));
    const pair = pairWith('<img src="https://e.com/p.png?a=1&amp;b=2"><img src="blob:gone">');
    const media = [
      { kind: 'image' as const, src },
      { kind: 'video' as const, src: 'https://e.com/v' },
    ];
    const question = { ...pair.question, metadata: { media } };
    const [ready] = await inlineImages([{ ...pair, question }], 'pdf', true);
    expect(ready!.question.metadata?.media?.map((item) => item.src)).toEqual([
      'data:image/png;base64,AAAA',
      'https://e.com/v',
    ]);
    expect(ready!.answer.htmlContent).toBe(
      '<img src="data:image/png;base64,AAAA"><img src="blob:gone">'
    );
    expect(load).toHaveBeenCalledWith([src, 'blob:gone']);
  });
});
