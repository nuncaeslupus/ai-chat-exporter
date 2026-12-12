/**
 * Styled inline runs for the PDF exporter: bold, italic, inline code, links,
 * strikethrough and math inside a paragraph or list item. The renderer used
 * to flatten a paragraph to one plain string, so none of these showed.
 *
 * Wrapping is still jsPDF's own (`splitTextToSize` on the plain text); the
 * lines are then mapped back onto the runs, so plain paragraphs come out as
 * exactly one `text()` call per line, as before.
 */
import type { jsPDF } from 'jspdf';
import type { InlineContent } from '../types';
import { mathToText } from '../utils/math-text';
import { embeddedFontRenders } from '../utils/pdf-characters';

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  url?: string;
}

/** Flatten nested inline content into styled runs. */
export function toRuns(content: InlineContent[], inherited: Omit<Run, 'text'> = {}): Run[] {
  const runs: Run[] = [];
  for (const item of content) {
    switch (item.type) {
      case 'bold':
      case 'italic': {
        const style = { ...inherited, [item.type]: true };
        if (item.children?.length) runs.push(...toRuns(item.children, style));
        else runs.push({ ...style, text: item.text });
        break;
      }
      case 'code':
        runs.push({ ...inherited, code: true, text: item.text });
        break;
      case 'link':
        runs.push({ ...inherited, text: item.text, ...(item.url ? { url: item.url } : {}) });
        break;
      case 'strikethrough':
        runs.push({ ...inherited, strike: true, text: item.text });
        break;
      case 'math':
        runs.push({ ...inherited, italic: true, text: mathToText(item.text, embeddedFontRenders) });
        break;
      default:
        runs.push({ ...inherited, text: item.text });
    }
  }
  return runs.filter((r) => r.text);
}

const sameStyle = (a: Run, b: Run) =>
  !!a.bold === !!b.bold &&
  !!a.italic === !!b.italic &&
  !!a.code === !!b.code &&
  !!a.strike === !!b.strike &&
  a.url === b.url;

/**
 * Wrap runs to `width`, returning each line as its styled segments. `measure`
 * sets the font of its style before `splitTextToSize` runs, so wrapping uses
 * body-text metrics.
 */
export function wrapRuns(doc: jsPDF, runs: Run[], width: number): Run[][] {
  const plain = runs.map((r) => r.text).join('');
  const lines = doc.splitTextToSize(plain, width) as string[];
  // Character index -> run, to slice each wrapped line back into runs.
  const owner: number[] = [];
  // UTF-16 units, to match string indexing below.
  runs.forEach((r, i) => {
    owner.push(...new Array<number>(r.text.length).fill(i));
  });
  const out: Run[][] = [];
  let cursor = 0;
  for (const line of lines) {
    const start = plain.indexOf(line, cursor);
    const from = start === -1 ? cursor : start;
    const segs: Run[] = [];
    for (let c = from; c < from + line.length && c < plain.length; c++) {
      const run = runs[owner[c] ?? 0];
      if (!run) continue;
      const last = segs[segs.length - 1];
      if (last && sameStyle(last, run)) last.text += plain[c];
      else segs.push({ ...run, text: plain[c] ?? '' });
    }
    out.push(segs.length > 0 ? segs : [{ text: line }]);
    cursor = from + line.length;
  }
  return out;
}

export interface RunStyle {
  bodyFont: string;
  codeFont: string;
  size: number;
  textColor: [number, number, number];
  linkColor: [number, number, number];
  codeBackground: [number, number, number];
}

/** Draw one wrapped line of segments starting at (x, y). */
export function drawRunLine(
  doc: jsPDF,
  segs: Run[],
  x: number,
  y: number,
  style: RunStyle,
  sanitize: (s: string) => string
): void {
  let cursor = x;
  for (const seg of segs) {
    const text = sanitize(seg.text);
    if (!text) continue;
    if (seg.code) {
      doc.setFont(style.codeFont, 'normal');
      doc.setFontSize(style.size * 0.92);
    } else {
      // Source Sans ships no bold-italic face here: bold wins.
      doc.setFont(style.bodyFont, seg.bold ? 'bold' : seg.italic ? 'italic' : 'normal');
      doc.setFontSize(style.size);
    }
    const w = doc.getTextWidth(text);
    const h = style.size * 0.3528; // pt -> mm
    if (seg.code) {
      doc.setFillColor(...style.codeBackground);
      doc.rect(cursor - 0.4, y - h * 0.8, w + 0.8, h * 1.05, 'F');
    }
    doc.setTextColor(...(seg.url ? style.linkColor : style.textColor));
    doc.text(text, cursor, y);
    if (seg.url) doc.link(cursor, y - h * 0.8, w, h, { url: seg.url });
    if (seg.strike) {
      doc.setDrawColor(...style.textColor);
      doc.setLineWidth(0.2);
      doc.line(cursor, y - h * 0.3, cursor + w, y - h * 0.3);
    }
    cursor += w;
  }
  doc.setFont(style.bodyFont, 'normal');
  doc.setFontSize(style.size);
  doc.setTextColor(...style.textColor);
}
