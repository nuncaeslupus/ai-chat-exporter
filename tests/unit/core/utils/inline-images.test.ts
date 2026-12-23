import { describe, it, expect, vi, beforeEach } from 'vitest';
import { inlineBlobImages } from '../../../../src/core/utils/inline-images';
import { createTestQAPair } from '../../../utils/exporter-helpers';

const load = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/core/utils/image-loader', () => ({ loadImagesParallel: load }));

const pairWith = (htmlContent: string) => {
  const pair = createTestQAPair(0, 'Draw a tavern', 'Here');
  return { ...pair, answer: { ...pair.answer, htmlContent } };
};

describe('inlineBlobImages', () => {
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
    const [pair] = await inlineBlobImages([pairWith(html)], 'md');
    expect(pair!.answer.htmlContent).toBe(
      '<img class="x" src="data:image/png;base64,AAAA" alt="One"><img src="blob:gone"><img src="https://e.com/p.png">'
    );
    expect(load).toHaveBeenCalledWith(['blob:a', 'blob:gone']);
  });

  it('loads nothing for formats that hold no pictures in the text', async () => {
    const pairs = [pairWith('<img src="blob:a">')];
    expect(await inlineBlobImages(pairs, 'json')).toBe(pairs);
    expect(load).not.toHaveBeenCalled();
  });
});
