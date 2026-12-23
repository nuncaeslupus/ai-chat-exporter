/**
 * The Devanagari glyphs in a PDF, checked against HarfBuzz (what Chrome,
 * Firefox and LibreOffice shape with): same glyphs, same places.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import * as hb from 'harfbuzzjs';
import { PdfShaper } from '../../../../src/core/exporters/pdf-shaping';

const ROOT = resolve(__dirname, '../../../..');

const consonants = Array.from({ length: 0x939 - 0x915 + 1 }, (_, i) =>
  String.fromCharCode(0x915 + i)
);
const signs = ['', 'ा', 'ि', 'ी', 'ु', 'ू', 'ृ', 'े', 'ै', 'ो', 'ौ', 'ं', 'िं', 'ीं', 'ँ', 'ः', '्', '़'];

function samples(): string[] {
  const locale = readFileSync(resolve(ROOT, '_locales/hi/messages.json'), 'utf-8');
  const words = locale.match(/[\u0900-\u097f\u200c\u200d]+/gu) ?? [];
  const syllables = consonants.flatMap((c) =>
    signs.flatMap((s) => [c + s, `र्${c}${s}`, `${c}्र${s}`])
  );
  const conjuncts = consonants.flatMap((a) =>
    consonants.flatMap((b) =>
      ['', 'ि', 'ु', 'र्'].map((s) => (s === 'र्' ? s + a + '्' + b : `${a}्${b}${s}`))
    )
  );
  return [...new Set([...words, ...syllables, ...conjuncts, 'क्‍ष', 'क्‌ष'])];
}

describe.each(['normal', 'bold'])('PdfShaper (Devanagari %s)', (style) => {
  const file = readFileSync(resolve(ROOT, `build/.generated/pdf-fonts/devanagari-${style}.ttf`));
  const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);

  it('places the same glyphs as HarfBuzz', () => {
    const shaper = new PdfShaper(bytes);
    const font = new hb.Font(new hb.Face(new hb.Blob(bytes)));
    const em = 1000;

    const reference = (text: string): string => {
      const buffer = new hb.Buffer();
      buffer.addText(text);
      buffer.guessSegmentProperties();
      hb.shape(font, buffer);
      const positions = buffer.getGlyphPositions();
      let pen = 0;
      const glyphs = buffer.getGlyphInfos().map((info, i) => {
        const p = positions[i] ?? { xAdvance: 0, xOffset: 0, yOffset: 0 };
        const placed = `${info.codepoint}@${pen + p.xOffset},${p.yOffset}`;
        pen += p.xAdvance;
        return placed;
      });
      return `${glyphs.join(' ')} =${pen}`;
    };
    const ours = (text: string): string => {
      const { glyphs, width } = shaper.shape(text);
      const placed = glyphs.map((g) => `${g.id}@${Math.round(g.x * em)},${Math.round(g.y * em)}`);
      return `${placed.join(' ')} =${Math.round(width * em)}`;
    };

    const all = samples();
    expect(all.length).toBeGreaterThan(5000);
    expect(all.filter((text) => ours(text) !== reference(text))).toEqual([]);
  });
});
