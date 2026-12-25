import { describe, it, expect, vi } from 'vitest';
import type { Conversation } from '../../../../src/core/types';
import { DocxExporter } from '../../../../src/core/exporters/docx-exporter';
import { createTestQAPair } from '../../../utils/exporter-helpers';
import { extractDocxEntry } from '../../../utils/docx-helpers';
import { useLocaleMessages } from '../../../utils/locale-messages';

useLocaleMessages();

vi.mock('../../../../src/core/utils/image-loader', () => ({
  loadImagesParallel: () =>
    Promise.resolve(
      new Map([
        [
          'blob:tavern',
          {
            dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
            format: 'PNG',
            width: 1600,
            height: 900,
          },
        ],
        ['https://e.com/gone.png', null],
      ])
    ),
}));

describe('DocxExporter pictures', () => {
  it('embeds a picture with its caption, and links one it cannot read', async () => {
    const pair = createTestQAPair(0, 'Draw a tavern', 'Here');
    const htmlContent =
      '<img src="blob:tavern" alt="A tavern"><img src="https://e.com/gone.png" alt="Gone">';
    const pairs = [{ ...pair, answer: { ...pair.answer, htmlContent } }];
    const conversation = {
      id: 'c',
      title: 'Tavern',
      platform: 'gemini',
      pairs,
      url: 'https://gemini.google.com/app/c',
      exportedAt: new Date('2026-12-23T12:00:00Z'),
    } as unknown as Conversation;
    const result = await new DocxExporter().export(conversation, pairs, {
      format: 'docx',
      filename: 'x',
      showMetaInfo: false,
    });
    const xml = await extractDocxEntry(result.blob!, 'word/document.xml');
    // 600 px wide (the text width) in the format's own unit.
    expect(xml).toContain('<wp:extent cx="5715000"');
    expect(xml).toContain('>A tavern<');
    expect(xml).not.toContain('blob:');
    expect(xml).toContain('[Image: Gone] https://e.com/gone.png');
  });
});
