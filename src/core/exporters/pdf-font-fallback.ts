/**
 * Fallback faces for the PDF (R-2c): characters the four embedded faces lack
 * (Latin Extended, Greek, Cyrillic, Chinese, Japanese, Korean, Devanagari).
 *
 * jsPDF draws a whole string in one font and has no fallback of its own, so
 * this module does two things:
 *
 * 1. `loadFallbackFonts` scans the conversation once, fetches only the font
 *    slices (`fonts/pdf/*.ttf`, shipped with the extension, never the network)
 *    that cover its characters, and registers them with the document.
 * 2. `installFallback` wraps the document's `text`, `getTextWidth` and
 *    `splitTextToSize`, so every existing draw call splits a string into runs
 *    and draws each run in a face that has its glyphs. Strings the embedded
 *    faces cover go straight to jsPDF, untouched.
 *
 * jsPDF does not shape glyphs, which Devanagari needs: runs in a 'shaped' face
 * go through `pdf-shaping.ts` instead. Arabic and Hebrew are not shipped (they
 * also need right-to-left layout), so they keep the visible placeholder and
 * the popup's warning.
 */

import type { jsPDF, TextOptionsLight } from 'jspdf';
import { embeddedFontRenders } from '../utils/pdf-characters';
import type { PdfShaper } from './pdf-shaping';

type Range = readonly [number, number];

interface FaceEntry {
  id: string;
  /** 'body', 'code', 'cjk-sc' | 'cjk-jp' | 'cjk-kr', or 'shaped'. */
  group: string;
  /** Style slot -> file name, relative to the index. */
  files: Partial<Record<'normal' | 'bold' | 'italic', string>>;
  ranges: Range[];
}

interface FontIndex {
  faces: FaceEntry[];
}

const INDEX_PATH = 'fonts/pdf/index.json';
const KANA = /[぀-ヿ]/u;
const HAN = /\p{Script=Han}/u;
const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힯]/u;

/** Zero-width (non-)joiner: picks a letter form in Devanagari, draws nothing. */
const JOINER = /[\u200c\u200d]/u;

/**
 * What a line may not break inside: a Devanagari consonant cluster, or any
 * character with the combining marks that follow it.
 */
const CLUSTER =
  // eslint-disable-next-line security/detect-unsafe-regex -- each repetition starts at a consonant and the match never fails, so it cannot backtrack at length
  /(?:[\u0915-\u0939\u0958-\u095f\u0978-\u097f]\u093c?\u094d[\u200c\u200d]?)*.[\p{M}\u200c\u200d]*/gsu;

/** Where a character is allowed to break a line without a space (CJK). */
const BREAKABLE = /[⺀-鿿가-힯豈-﫿＀-￯]/u;

/** Punctuation that must not start a line (CJK line-breaking rules). */
const NO_LINE_START = /[、。，．・：；？！）」』】〕〉》”’ー…,.!?:;)\]]/u;

function covers(ranges: readonly Range[], cp: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const range = ranges[mid];
    if (!range) return false;
    if (cp < range[0]) hi = mid - 1;
    else if (cp > range[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function defaultResolve(path: string): string | null {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL?: (p: string) => string } } })
    .chrome?.runtime;
  return typeof runtime?.getURL === 'function' ? runtime.getURL(path) : null;
}

/** The fallback faces registered for one document. */
export class PdfFontFallback {
  private readonly cache = new Map<number, string | null>();

  constructor(
    /** Faces in preference order, each already registered under its `id`. */
    private readonly faces: FaceEntry[],
    private readonly primary: { body: string; code: string },
    /** Shapers of the 'shaped' faces, by `shaperKey`. */
    private readonly shapers: ReadonlyMap<string, PdfShaper> = new Map()
  ) {}

  /** True when some registered face draws `cp`; the sanitizer keeps it. */
  readonly covers = (cp: number): boolean =>
    this.faceFor(cp, 'body') !== null ||
    (this.shapers.size > 0 && JOINER.test(String.fromCodePoint(cp)));

  /** The shaper to draw `face` with, for scripts jsPDF cannot draw itself. */
  shaperFor(face: string, style: string): PdfShaper | undefined {
    return this.shapers.get(shaperKey(face, style));
  }

  private isShaped(face: string | null | undefined): boolean {
    return this.faces.some((f) => f.id === face && f.group === 'shaped');
  }

  /**
   * The face to draw `cp` with while `family` is the current font, or null
   * when the current font has it (or nothing does).
   */
  private faceFor(cp: number, family: string): string | null {
    const code = family === this.primary.code;
    const key = code ? -cp - 1 : cp;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const group = code ? 'code' : 'body';
    const face =
      this.faces.find(
        (f) => (f.group === group || f.group.startsWith('cjk')) && covers(f.ranges, cp)
      ) ?? this.faces.find((f) => covers(f.ranges, cp));
    const id = face?.id ?? null;
    this.cache.set(key, id);
    return id;
  }

  private stylesOf(id: string): FaceEntry['files'] {
    return this.faces.find((f) => f.id === id)?.files ?? {};
  }

  /** Split `text` into runs of one face each; null face = the current font. */
  runs(text: string, family: string): { text: string; face: string | null }[] {
    const out: { text: string; face: string | null }[] = [];
    for (const char of text) {
      const cp = char.codePointAt(0) ?? 0;
      const last = out[out.length - 1];
      if (last && JOINER.test(char) && this.isShaped(last.face)) {
        last.text += char;
        continue;
      }
      const face = cp < 0x80 || embeddedFontRenders(char) ? null : this.faceFor(cp, family);
      if (last?.face === face) last.text += char;
      else out.push({ text: char, face });
    }
    return out;
  }

  /** Does `text` need any fallback face under the current font? */
  needs(text: string, family: string): boolean {
    return this.runs(text, family).some((r) => r.face !== null);
  }

  /** The style slot to use in `face` when the current style is `style`. */
  styleIn(face: string, style: string): string {
    const files = this.stylesOf(face);
    return style in files ? style : 'normal';
  }
}

const shaperKey = (face: string, style: string): string => `${face}/${style}`;

/**
 * Fetch and register the fallback faces the chat and the PDF's own labels need.
 * A face that cannot be read (tests, a damaged install) is left out and its
 * characters degrade to the placeholder; null when no face is left or needed.
 */
export async function loadFallbackFonts(
  doc: jsPDF,
  { chat, labels }: { chat: string; labels: string },
  primary: { body: string; code: string },
  resolveUrl: (path: string) => string | null = defaultResolve
): Promise<PdfFontFallback | null> {
  const text = chat + labels;
  const missing = new Set<number>();
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0;
    if (cp >= 0x80 && !embeddedFontRenders(char)) missing.add(cp);
  }
  const indexUrl = resolveUrl(INDEX_PATH);
  if (missing.size === 0 || !indexUrl) return null;

  try {
    const index = (await (await fetch(indexUrl)).json()) as FontIndex;
    // Han characters are shared by Chinese, Japanese and Korean, but drawn
    // differently; prefer the face of the language the chat is written in, and
    // of the labels only when the chat has none of these scripts.
    const written = [HAN, KANA, HANGUL].some((script) => script.test(chat)) ? chat : labels;
    const cjkOrder = KANA.test(written)
      ? ['cjk-jp', 'cjk-sc', 'cjk-kr']
      : HANGUL.test(written)
        ? ['cjk-kr', 'cjk-sc', 'cjk-jp']
        : ['cjk-sc', 'cjk-jp', 'cjk-kr'];
    const rank = (group: string) => {
      const cjk = cjkOrder.indexOf(group);
      return cjk === -1 ? 0 : cjk + 1;
    };
    const ordered = [...index.faces].sort((a, b) => rank(a.group) - rank(b.group));

    // One face per missing character, in both the body and the code group.
    const needed = new Set<FaceEntry>();
    for (const cp of missing) {
      for (const group of ['body', 'code']) {
        const face =
          ordered.find(
            (f) => (f.group === group || f.group.startsWith('cjk')) && covers(f.ranges, cp)
          ) ?? ordered.find((f) => covers(f.ranges, cp));
        if (face) needed.add(face);
      }
    }
    if (needed.size === 0) return null;

    const shapers = new Map<string, PdfShaper>();
    const load = async (face: FaceEntry): Promise<void> => {
      const shaping = face.group === 'shaped' ? await import('./pdf-shaping') : null;
      await Promise.all(
        Object.entries(face.files).map(async ([style, file]) => {
          const url = resolveUrl(`fonts/pdf/${file}`);
          if (!url) throw new Error(`no URL for ${file}`);
          const response = await fetch(url);
          if (!response.ok) throw new Error(`${file}: HTTP ${String(response.status)}`);
          const bytes = await response.arrayBuffer();
          if (shaping) shapers.set(shaperKey(face.id, style), new shaping.PdfShaper(bytes));
          doc.addFileToVFS(file, toBase64(bytes));
          doc.addFont(file, face.id, style);
        })
      );
    };
    // One face that fails must not take the others with it.
    const candidates = ordered.filter((f) => needed.has(f));
    const results = await Promise.allSettled(candidates.map(load));
    const faces = candidates.filter((face, i) => {
      const result = results[i];
      if (result?.status !== 'rejected') return true;
      console.warn(`[PDF Exporter] Fallback font ${face.id} unavailable:`, result.reason);
      return false;
    });
    if (faces.length === 0) return null;
    return new PdfFontFallback(faces, primary, shapers);
  } catch (error) {
    console.warn('[PDF Exporter] Fallback fonts unavailable:', error);
    return null;
  }
}

/**
 * Route the document's text calls through `fallback`, so a string mixing
 * scripts is drawn run by run, each in a face that has its glyphs.
 */
export function installFallback(doc: jsPDF, fallback: PdfFontFallback): void {
  const text = doc.text.bind(doc);
  const getTextWidth = doc.getTextWidth.bind(doc);
  const splitTextToSize = doc.splitTextToSize.bind(doc);

  const current = () => {
    const font = doc.getFont();
    return { family: font.fontName, style: font.fontStyle };
  };

  /** The font size in document units. */
  const em = () => doc.getFontSize() / doc.internal.scaleFactor;

  /**
   * Width of one run, drawn at (x, y) first when a position is given.
   * Leaves the current font as it found it.
   */
  const layRun = (
    run: { text: string; face: string | null },
    at?: { x: number; y: number; options: TextOptionsLight }
  ): number => {
    const { family, style } = current();
    const faceStyle = run.face ? fallback.styleIn(run.face, style) : style;
    if (run.face) doc.setFont(run.face, faceStyle);
    const shaper = run.face ? fallback.shaperFor(run.face, faceStyle) : undefined;
    if (at && shaper) {
      shaper.draw(doc, run.text, at.x, at.y, em(), (chars, x, y) => text(chars, x, y, at.options));
    } else if (at) {
      text(run.text, at.x, at.y, at.options);
    }
    const width = shaper ? shaper.shape(run.text).width * em() : getTextWidth(run.text);
    if (run.face) doc.setFont(family, style);
    return width;
  };

  const runWidth = (value: string): number => {
    const { family } = current();
    if (!fallback.needs(value, family)) return getTextWidth(value);
    return fallback.runs(value, family).reduce((width, run) => width + layRun(run), 0);
  };

  const drawLine = (line: string, x: number, y: number, options?: TextOptionsLight) => {
    const { family } = current();
    const { align, maxWidth: _maxWidth, ...rest } = options ?? {};
    const total = runWidth(line);
    let cursor = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
    for (const run of fallback.runs(line, family)) {
      cursor += layRun(run, { x: cursor, y, options: rest });
    }
  };

  doc.getTextWidth = runWidth;

  doc.text = ((value: string | string[], x: number, y: number, options?: TextOptionsLight) => {
    const lines = Array.isArray(value) ? value : [value];
    const { family } = current();
    if (!lines.some((line) => fallback.needs(line, family))) {
      return text(value, x, y, options);
    }
    const step = (doc.getFontSize() * doc.getLineHeightFactor()) / doc.internal.scaleFactor;
    // jsPDF wraps to `maxWidth` itself; the run-by-run path must do the same.
    const maxWidth = options?.maxWidth;
    const wrapped = maxWidth
      ? lines.flatMap((line) => line.split('\n').flatMap((p) => wrap(p, maxWidth, runWidth)))
      : lines;
    wrapped.forEach((line, i) => {
      drawLine(line, x, y + i * step, options);
    });
    return doc;
  }) as typeof doc.text;

  doc.splitTextToSize = ((value: string, width: number, options?: unknown) => {
    const { family } = current();
    if (!fallback.needs(value, family)) return splitTextToSize(value, width, options) as string[];
    return value.split('\n').flatMap((paragraph) => wrap(paragraph, width, runWidth));
  }) as typeof doc.splitTextToSize;
}

/**
 * Greedy wrap that may break between spaces and also between any two CJK
 * characters (which are written without spaces).
 */
export function wrap(paragraph: string, width: number, measure: (s: string) => number): string[] {
  const tokens = paragraph.match(/\s+|[^\s]/gu) ?? [];
  // Glue non-breakable characters into words.
  const words: string[] = [];
  for (const token of tokens) {
    const last = words[words.length - 1];
    const glue =
      last !== undefined &&
      !/\s/u.test(token) &&
      !/\s$/u.test(last) &&
      (NO_LINE_START.test(token) || (!BREAKABLE.test(token) && !BREAKABLE.test(last.slice(-1))));
    if (glue) words[words.length - 1] = last + token;
    else words.push(token);
  }

  const lines: string[] = [];
  let line = '';
  // Indentation of the source line is kept; only whitespace at a soft break is dropped.
  let afterBreak = false;
  for (const word of words) {
    if (measure((line + word).trimEnd()) <= width) {
      line = line === '' && afterBreak ? word.trimStart() : line + word;
      continue;
    }
    if (line.trim() !== '') lines.push(line.trimEnd());
    line = '';
    afterBreak = true;
    if (/^\s+$/u.test(word)) continue;
    if (measure(word) <= width) {
      line = word;
      continue;
    }
    // A single word wider than the line breaks by character (or by Devanagari
    // cluster, which is drawn as one shape), never right
    // before punctuation that must not start a line.
    const chars = word.match(CLUSTER) ?? [];
    chars.forEach((char, i) => {
      const next = chars[i + 1];
      const keepWithNext = next !== undefined && NO_LINE_START.test(next);
      if (line !== '' && measure(line + char + (keepWithNext ? next : '')) > width) {
        lines.push(line);
        line = '';
      }
      line += char;
    });
  }
  lines.push(line.trimEnd());
  return lines;
}
