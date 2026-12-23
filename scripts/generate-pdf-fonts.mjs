/**
 * Generate the base64 font module the PDF exporter embeds (R-2b).
 *
 * jsPDF's `addFileToVFS` needs TrueType. `@fontsource` ships woff/woff2 only, so
 * each face is decompressed back to its sfnt with `wawoff2` — woff2 is a
 * container around the same TrueType tables, so this is a lossless unwrap, not a
 * re-encode.
 *
 * The output is NOT committed. Fonts arrive as versioned dependencies and the
 * base64 is derived from them at build time, so there are no font bytes in git
 * and no licence provenance tracked by hand. `pnpm prebuild` / `pretest` run this.
 *
 * Only the four faces the exporter actually calls `setFont` with are emitted —
 * body normal/bold/italic and code normal. Adding a fifth means adding a
 * `setFont` call that needs it.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import wawoff2 from 'wawoff2';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'src/core/exporters/pdf-fonts.generated.ts');

/** jsPDF identifies a face by (family, style); these are the four we register. */
const FACES = [
  {
    constant: 'SOURCE_SANS_3_NORMAL',
    file: '@fontsource/source-sans-3/files/source-sans-3-latin-400-normal.woff2',
    vfs: 'SourceSans3-Regular.ttf',
    family: 'SourceSans3',
    style: 'normal',
  },
  {
    constant: 'SOURCE_SANS_3_BOLD',
    file: '@fontsource/source-sans-3/files/source-sans-3-latin-600-normal.woff2',
    vfs: 'SourceSans3-SemiBold.ttf',
    family: 'SourceSans3',
    style: 'bold',
  },
  {
    constant: 'SOURCE_SANS_3_ITALIC',
    file: '@fontsource/source-sans-3/files/source-sans-3-latin-400-italic.woff2',
    vfs: 'SourceSans3-Italic.ttf',
    family: 'SourceSans3',
    style: 'italic',
  },
  {
    constant: 'IBM_PLEX_MONO_NORMAL',
    file: '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
    vfs: 'IBMPlexMono-Regular.ttf',
    family: 'IBMPlexMono',
    style: 'normal',
  },
];

/**
 * Codepoint ranges an sfnt's cmap covers (format 4 and 12).
 *
 * Emitted so the PDF's character transliteration can ask what the embedded font
 * actually renders instead of assuming Windows-1252. Hardcoding a list would
 * rot the moment a font version changes its subset.
 */
function cmapRanges(sfnt) {
  const numTables = sfnt.readUInt16BE(4);
  let cmapOff = 0;
  for (let i = 0; i < numTables; i++) {
    const o = 12 + i * 16;
    if (sfnt.subarray(o, o + 4).toString('latin1') === 'cmap') cmapOff = sfnt.readUInt32BE(o + 8);
  }
  if (!cmapOff) return [];

  const n = sfnt.readUInt16BE(cmapOff + 2);
  let fmt4 = 0;
  let fmt12 = 0;
  for (let i = 0; i < n; i++) {
    const o = cmapOff + 4 + i * 8;
    const off = cmapOff + sfnt.readUInt32BE(o + 4);
    const format = sfnt.readUInt16BE(off);
    if (format === 4 && !fmt4) fmt4 = off;
    if (format === 12) fmt12 = off;
  }

  const ranges = [];
  if (fmt12) {
    const groups = sfnt.readUInt32BE(fmt12 + 12);
    for (let i = 0; i < groups; i++) {
      const o = fmt12 + 16 + i * 12;
      ranges.push([sfnt.readUInt32BE(o), sfnt.readUInt32BE(o + 4)]);
    }
    return ranges;
  }
  if (fmt4) {
    const segX2 = sfnt.readUInt16BE(fmt4 + 6);
    for (let i = 0; i < segX2 / 2; i++) {
      const end = sfnt.readUInt16BE(fmt4 + 14 + i * 2);
      const start = sfnt.readUInt16BE(fmt4 + 16 + segX2 + i * 2);
      if (start <= end && start !== 0xffff) ranges.push([start, end]);
    }
  }
  return ranges;
}

/** A codepoint every face renders — the intersection, since all four are used. */
function intersectCoverage(perFace) {
  const covered = (ranges, cp) => ranges.some(([a, b]) => cp >= a && cp <= b);
  const lo = Math.min(...perFace.flat(1).map(([a]) => a));
  const hi = Math.max(...perFace.flat(1).map(([, b]) => b));
  const out = [];
  let start = null;
  for (let cp = lo; cp <= Math.min(hi, 0xffff); cp++) {
    const all = perFace.every((r) => covered(r, cp));
    if (all && start === null) start = cp;
    if (!all && start !== null) {
      out.push([start, cp - 1]);
      start = null;
    }
  }
  if (start !== null) out.push([start, Math.min(hi, 0xffff)]);
  return out;
}

/** woff2 -> TrueType sfnt, asserting the result really is TrueType. */
async function toTrueType(relativePath) {
  const buffer = await readFile(resolve(ROOT, 'node_modules', relativePath));
  const sfnt = Buffer.from(await wawoff2.decompress(buffer));
  const tag = sfnt.subarray(0, 4).toString('hex');
  if (tag !== '00010000') {
    throw new Error(`${relativePath}: expected a TrueType sfnt, got tag 0x${tag}`);
  }
  return sfnt;
}

const entries = [];
const perFaceRanges = [];
let total = 0;
for (const face of FACES) {
  const sfnt = await toTrueType(face.file);
  total += sfnt.length;
  perFaceRanges.push(cmapRanges(sfnt));
  entries.push({ ...face, base64: sfnt.toString('base64') });
}
const coverage = intersectCoverage(perFaceRanges);

const body = entries
  .map(
    (e) => `  {
    vfsName: '${e.vfs}',
    family: '${e.family}',
    style: '${e.style}',
    base64:
      '${e.base64}',
  },`
  )
  .join('\n');

const source = `/**
 * GENERATED by scripts/generate-pdf-fonts.mjs — do not edit, do not commit.
 *
 * Base64 TrueType for the faces the PDF exporter embeds. Regenerate with
 * \`pnpm generate:pdf-fonts\`; it runs automatically before build and test.
 */

export interface EmbeddedFont {
  /** Name inside jsPDF's virtual file system. */
  vfsName: string;
  /** Family passed to \`doc.setFont(family, style)\`. */
  family: string;
  /** jsPDF style slot: 'normal' | 'bold' | 'italic'. */
  style: string;
  /** The TrueType file, base64-encoded. */
  base64: string;
}

export const EMBEDDED_FONTS: EmbeddedFont[] = [
${body}
];

/**
 * Inclusive codepoint ranges every embedded face renders.
 *
 * The INTERSECTION across all four: a character only survives if body
 * normal/bold/italic and the mono face all have it, since any of them may be
 * selected when it is drawn.
 */
export const EMBEDDED_FONT_COVERAGE: readonly (readonly [number, number])[] = [
${coverage.map(([a, b]) => `  [${a}, ${b}],`).join('\n')}
];
`;

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, source, 'utf-8');
console.log(
  `generate-pdf-fonts: ${String(entries.length)} faces, ${String(Math.round(total / 1024))} KB TrueType, ` +
    `${String(coverage.length)} covered ranges -> ${OUT}`
);

/*
 * Fallback faces (R-2c): scripts the four embedded faces lack — Latin
 * Extended (Polish, Turkish, Vietnamese), Greek, Cyrillic and CJK.
 *
 * These are NOT base64 in the bundle: each fontsource slice becomes its own
 * TrueType file under `build/.generated/pdf-fonts/`, copied to
 * `dist/<browser>/fonts/pdf/` and fetched by the exporter only when a
 * conversation contains a character that slice covers. `index.json` maps
 * every slice to the codepoints it renders. Devanagari is marked 'shaped': the
 * exporter lays it out with fontkit, because jsPDF does not shape glyphs.
 * Arabic and Hebrew are left out: they also need right-to-left layout.
 */
const FALLBACK_OUT = resolve(ROOT, 'build/.generated/pdf-fonts');
const FALLBACK_PACKAGES = [
  'source-sans-3',
  'ibm-plex-mono',
  'noto-sans-sc',
  'noto-sans-jp',
  'noto-sans-kr',
  'noto-sans-devanagari',
];
const fs = await import('node:fs');

async function packageVersion(name) {
  const pkg = JSON.parse(
    await readFile(resolve(ROOT, 'node_modules/@fontsource', name, 'package.json'), 'utf-8')
  );
  return `${name}@${pkg.version}`;
}

/**
 * Devanagari blocks. The slice also has joiners, dashes and a dotted circle,
 * which must not be what pulls the face (and the shaper) into an export.
 */
const DEVANAGARI = [
  [0x0900, 0x097f],
  [0x1cd0, 0x1cff],
  [0xa8e0, 0xa8ff],
];

function clipRanges(ranges, blocks) {
  return blocks.flatMap(([from, to]) =>
    ranges
      .filter(([a, b]) => a <= to && b >= from)
      .map(([a, b]) => [Math.max(a, from), Math.min(b, to)])
  );
}

/** Group: which primary family a slice stands in for ('cjk' serves both). */
const LATIN_SLICES = ['latin-ext', 'vietnamese', 'greek', 'greek-ext', 'cyrillic', 'cyrillic-ext'];
function fallbackSources() {
  const sources = [];
  const pkgDir = (name) => `@fontsource/${name}/files`;
  for (const slice of LATIN_SLICES) {
    const styles = {
      normal: `${pkgDir('source-sans-3')}/source-sans-3-${slice}-400-normal.woff2`,
      bold: `${pkgDir('source-sans-3')}/source-sans-3-${slice}-600-normal.woff2`,
      italic: `${pkgDir('source-sans-3')}/source-sans-3-${slice}-400-italic.woff2`,
    };
    sources.push({ id: `body-${slice}`, group: 'body', styles });
    const mono = `${pkgDir('ibm-plex-mono')}/ibm-plex-mono-${slice}-400-normal.woff2`;
    if (fs.existsSync(resolve(ROOT, 'node_modules', mono))) {
      sources.push({ id: `code-${slice}`, group: 'code', styles: { normal: mono } });
    }
  }
  const devanagari = `${pkgDir('noto-sans-devanagari')}/noto-sans-devanagari-devanagari`;
  sources.push({
    id: 'devanagari',
    group: 'shaped',
    styles: { normal: `${devanagari}-400-normal.woff2`, bold: `${devanagari}-600-normal.woff2` },
    blocks: DEVANAGARI,
  });
  for (const [lang, name] of [
    ['sc', 'noto-sans-sc'],
    ['jp', 'noto-sans-jp'],
    ['kr', 'noto-sans-kr'],
  ]) {
    const dir = resolve(ROOT, 'node_modules', pkgDir(name));
    for (const file of fs.readdirSync(dir)) {
      const match = /-(\d+)-400-normal\.woff2$/.exec(file);
      if (match) {
        sources.push({
          id: `${lang}-${match[1]}`,
          group: `cjk-${lang}`,
          styles: { normal: `${pkgDir(name)}/${file}` },
        });
      }
    }
  }
  return sources;
}

const stamp = (await Promise.all(FALLBACK_PACKAGES.map(packageVersion))).join(' ');
const indexPath = resolve(FALLBACK_OUT, 'index.json');
let cached = false;
try {
  cached = JSON.parse(await readFile(indexPath, 'utf-8')).stamp === stamp;
} catch {
  cached = false;
}
if (cached) {
  console.log('generate-pdf-fonts: fallback faces up to date');
} else {
  fs.rmSync(FALLBACK_OUT, { recursive: true, force: true });
  await mkdir(FALLBACK_OUT, { recursive: true });
  const faces = [];
  let bytes = 0;
  for (const source of fallbackSources()) {
    const files = {};
    let ranges = null;
    for (const [style, file] of Object.entries(source.styles)) {
      const sfnt = await toTrueType(file);
      const name = `${source.id}-${style}.ttf`;
      await writeFile(resolve(FALLBACK_OUT, name), sfnt);
      bytes += sfnt.length;
      files[style] = name;
      ranges ??= cmapRanges(sfnt).filter(([a]) => a > 0x7f);
    }
    if (source.blocks) ranges = clipRanges(ranges, source.blocks);
    faces.push({ id: source.id, group: source.group, files, ranges });
  }
  await writeFile(indexPath, JSON.stringify({ stamp, faces }), 'utf-8');
  console.log(
    `generate-pdf-fonts: ${String(faces.length)} fallback faces, ` +
      `${String(Math.round(bytes / 1024 / 1024))} MB TrueType -> ${FALLBACK_OUT}`
  );
}
