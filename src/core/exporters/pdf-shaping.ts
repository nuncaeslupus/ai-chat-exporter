/**
 * Glyph shaping for the PDF's Devanagari face (Hindi, Marathi, Nepali).
 *
 * Devanagari letters join and reorder ("क्षि" is one shape with its vowel sign
 * drawn first), and jsPDF only maps one character to one glyph. fontkit picks
 * and places the glyphs from the font's own tables; the result is drawn glyph
 * by glyph through jsPDF's normal text call.
 *
 * jsPDF has no "draw glyph N" call, so each glyph gets a private-use character
 * in the registered font's character map. Those characters never reach the
 * reader: the text is tagged with what was written, for copy and search.
 *
 * Reached only through a dynamic `import()`, so fontkit is read from disk only
 * when a document has such text.
 */

import { create, type Font, registerFormat, registerShaper } from 'fontkit/core';
import { TTFFont } from 'fontkit/formats/TTFFont';
import { IndicShaper } from 'fontkit/shapers/IndicShaper';
import type { jsPDF } from 'jspdf';

// Only the parts Devanagari needs: the full package is four times the size.
registerFormat(TTFFont);
registerShaper(IndicShaper);

const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_SIZE = 0x1900;
const VIRAMA = 0x94d;

interface Glyph {
  id: number;
  /** The character a viewer that ignores `ActualText` reports for this glyph. */
  codePoint: number | undefined;
  /** Position from the start of the run, in ems. */
  x: number;
  y: number;
  advance: number;
}

interface ShapedText {
  glyphs: Glyph[];
  /** Total width, in ems. */
  width: number;
}

/** The parts of jsPDF's parsed TrueType font used here (not in its types). */
interface TtfMetadata {
  cmap: { unicode: { codeMap: Record<number, number> } };
  toUnicode: Record<number, number>;
}

function metadataOf(doc: jsPDF): TtfMetadata {
  return (doc.getFont() as unknown as { metadata: TtfMetadata }).metadata;
}

function utf16Hex(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0');
  }
  return hex;
}

/** Shapes and draws text in one font file. */
export class PdfShaper {
  private readonly font: Font;
  private readonly cache = new Map<string, ShapedText>();

  constructor(bytes: ArrayBuffer) {
    this.font = create(new Uint8Array(bytes)) as Font;
    if (this.font.numGlyphs > PRIVATE_USE_SIZE) {
      throw new Error('font has more glyphs than there are private-use characters');
    }
  }

  shape(text: string): ShapedText {
    const hit = this.cache.get(text);
    if (hit) return hit;
    // Composed, because fontkit does not join a letter written as base + dot.
    const run = this.font.layout(text.normalize('NFC'));
    const em = this.font.unitsPerEm;
    let pen = 0;
    const glyphs = run.glyphs.map((glyph, i) => {
      const position = run.positions[i] ?? { xAdvance: 0, xOffset: 0, yOffset: 0 };
      const placed: Glyph = {
        id: glyph.id,
        codePoint: glyph.codePoints.find((cp) => cp !== VIRAMA) ?? glyph.codePoints[0],
        x: (pen + position.xOffset) / em,
        y: position.yOffset / em,
        advance: glyph.advanceWidth / em,
      };
      pen += position.xAdvance;
      return placed;
    });
    const shaped = { glyphs, width: pen / em };
    this.cache.set(text, shaped);
    return shaped;
  }

  /**
   * Draw `text` at (x, y) with `draw`, jsPDF's own text call. The document's
   * current font must be this shaper's; `em` is the font size in document units.
   */
  draw(
    doc: jsPDF,
    text: string,
    x: number,
    y: number,
    em: number,
    draw: (chars: string, x: number, y: number) => void
  ): void {
    const { cmap, toUnicode } = metadataOf(doc);
    const { glyphs } = this.shape(text);

    // Neighbours that sit where jsPDF would put them anyway share one call.
    const chunks: { chars: string; x: number; y: number; end: number }[] = [];
    for (const glyph of glyphs) {
      const code = PRIVATE_USE_START + glyph.id;
      cmap.unicode.codeMap[code] = glyph.id;
      const char = String.fromCharCode(code);
      const last = chunks[chunks.length - 1];
      if (last?.y === glyph.y && Math.abs(last.end - glyph.x) < 1e-6) {
        last.chars += char;
        last.end += glyph.advance;
      } else {
        chunks.push({ chars: char, x: glyph.x, y: glyph.y, end: glyph.x + glyph.advance });
      }
    }

    const { write } = doc.internal as unknown as { write: (line: string) => void };
    write(`/Span <</ActualText <${utf16Hex(text)}>>> BDC`);
    for (const chunk of chunks) draw(chunk.chars, x + chunk.x * em, y - chunk.y * em);
    write('EMC');

    // jsPDF has just recorded the private-use characters as the glyphs' text.
    for (const glyph of glyphs) {
      if (glyph.codePoint !== undefined) toUnicode[glyph.id] = glyph.codePoint;
    }
  }
}
