// Makes the subsets of Inter that the PDFs embed (src/pdf/assets/, see its README): only the characters of the ranges
// below, so that the script of the app carries about 100 KB of font data per weight instead of 340 KB (#98).
// `npm run fonts:subset` writes the two files; tests/unit/pdfAssets.test.ts fails while they differ from its output.
//
// fontkit's TrueType subsetter copies the outlines and metrics (glyf, loca, hmtx, hhea, maxp, head and the hinting
// tables) but no character map; the script adds cmap (format 4), a copy of OS/2 and name, and post without glyph names.
// The OpenType layout tables (GSUB, GPOS) are left out: pdf-lib places every glyph by its advance width and never applies
// GPOS kerning, so the PDFs lose only the contextual alternates of GSUB (`calt`: "->" stays two characters instead of an
// arrow, a hyphen between capitals keeps its normal height). The output is deterministic: same input, same bytes.

import fontkit from '@cantoo/fontkit';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The characters of the subset, as inclusive code point ranges; only those the font has are kept. Latin script for the
 * languages of Europe, Greek and Cyrillic (names and addresses of customers in Greece, Bulgaria and beyond), and the
 * punctuation, currency and symbols that texts, numbers and dates use.
 */
export const RANGES = [
  [0x0020, 0x007e], // Basic Latin
  [0x00a0, 0x00ff], // Latin-1 Supplement: umlauts, ß, §, ×, non-breaking space
  [0x0100, 0x024f], // Latin Extended-A and -B: Polish, Czech, Turkish, Romanian ș ț, …
  [0x0259, 0x0259], // ə (Azerbaijani)
  [0x02b9, 0x02dd], // spacing modifier letters: ʼ ˆ ˇ ˘ ˙ ˚ ˛ ˜ ˝
  [0x0300, 0x036f], // combining diacritical marks (text pasted in decomposed form)
  [0x0370, 0x03ff], // Greek
  [0x0400, 0x04ff], // Cyrillic
  [0x1e00, 0x1eff], // Latin Extended Additional: ẞ, Welsh, Vietnamese
  [0x2000, 0x206f], // General Punctuation: spaces, dashes, quotes, bullet, ellipsis, ‰, ‹ ›
  [0x2070, 0x209f], // superscripts and subscripts: m⁴, CO₂
  [0x20a0, 0x20cf], // currency symbols: €, ₹, ₺, ₽, …
  [0x2100, 0x214f], // letterlike symbols: №, ™, ℮
  [0x2150, 0x218f], // number forms: ⅓, ⅔, Ⅳ
  [0x2190, 0x21ff], // arrows
  [0x2200, 0x22ff], // mathematical operators: − ≈ ≠ ≤ ≥
  [0x25a0, 0x25ff], // geometric shapes: ■ □ ● ○
  [0x2713, 0x2713], // ✓
  [0x2717, 0x2717], // ✗
  [0xfffd, 0xfffd], // replacement character
];

/** The PDF fonts: the static TTFs of @expo-google-fonts/inter and where their subsets go */
export const FONTS = [
  { source: '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf', target: 'src/pdf/assets/Inter-Regular.subset.ttf' },
  { source: '@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf', target: 'src/pdf/assets/Inter-SemiBold.subset.ttf' },
];

/** The tables of a TrueType font by tag */
function readTables(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map();
  const count = view.getUint16(4);
  for (let i = 0; i < count; i++) {
    const record = 12 + i * 16;
    const tag = String.fromCharCode(...bytes.subarray(record, record + 4));
    const offset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    tables.set(tag, bytes.slice(offset, offset + length));
  }
  return tables;
}

function checksum(bytes) {
  const padded = new Uint8Array((bytes.length + 3) & ~3);
  padded.set(bytes);
  const view = new DataView(padded.buffer);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + view.getUint32(i)) >>> 0;
  return sum;
}

/** A TrueType font from its tables, with the table checksums and head.checkSumAdjustment */
function writeFont(tables) {
  const tags = [...tables.keys()].sort();
  const count = tags.length;
  const entrySelector = Math.floor(Math.log2(count));
  const searchRange = 2 ** entrySelector * 16;
  let size = 12 + count * 16;
  const offsets = tags.map((tag) => {
    const at = size;
    size += (tables.get(tag).length + 3) & ~3;
    return at;
  });
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, count);
  view.setUint16(6, searchRange);
  view.setUint16(8, entrySelector);
  view.setUint16(10, count * 16 - searchRange);
  tags.forEach((tag, i) => {
    const table = tables.get(tag);
    if (tag === 'head') new DataView(table.buffer, table.byteOffset).setUint32(8, 0);
    const record = 12 + i * 16;
    for (let c = 0; c < 4; c++) out[record + c] = tag.charCodeAt(c);
    view.setUint32(record + 4, checksum(table));
    view.setUint32(record + 8, offsets[i]);
    view.setUint32(record + 12, table.length);
    out.set(table, offsets[i]);
  });
  const head = offsets[tags.indexOf('head')];
  view.setUint32(head + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}

/** cmap with one format 4 subtable (Unicode BMP) for platform 0 and platform 3 */
function cmapTable(map) {
  const codes = [...map.keys()].sort((a, b) => a - b);
  // runs of consecutive characters whose glyphs are consecutive too, so that one idDelta maps the whole run
  const segments = [];
  for (const code of codes) {
    const glyph = map.get(code);
    const last = segments[segments.length - 1];
    if (last && code === last.end + 1 && glyph - code === last.delta) last.end = code;
    else segments.push({ start: code, end: code, delta: glyph - code });
  }
  segments.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const segCount = segments.length;
  const entrySelector = Math.floor(Math.log2(segCount));
  const searchRange = 2 ** entrySelector * 2;
  const length = 16 + segCount * 8;
  const sub = new DataView(new ArrayBuffer(length));
  sub.setUint16(0, 4);
  sub.setUint16(2, length);
  sub.setUint16(4, 0);
  sub.setUint16(6, segCount * 2);
  sub.setUint16(8, searchRange);
  sub.setUint16(10, entrySelector);
  sub.setUint16(12, segCount * 2 - searchRange);
  segments.forEach((s, i) => {
    sub.setUint16(14 + i * 2, s.end);
    sub.setUint16(16 + segCount * 2 + i * 2, s.start);
    sub.setUint16(16 + segCount * 4 + i * 2, (s.delta + 0x10000) & 0xffff);
    sub.setUint16(16 + segCount * 6 + i * 2, 0);
  });
  const table = new Uint8Array(4 + 2 * 8 + length);
  const view = new DataView(table.buffer);
  view.setUint16(0, 0);
  view.setUint16(2, 2);
  [
    [0, 3],
    [3, 1],
  ].forEach(([platform, encoding], i) => {
    view.setUint16(4 + i * 8, platform);
    view.setUint16(6 + i * 8, encoding);
    view.setUint32(8 + i * 8, 20);
  });
  table.set(new Uint8Array(sub.buffer), 20);
  return table;
}

/** The subset of a TrueType font for the code points of `ranges` */
export function subsetFont(bytes, ranges = RANGES) {
  const font = fontkit.create(bytes);
  const subset = font.createSubset();
  const map = new Map();
  for (const [from, to] of ranges) {
    for (let code = from; code <= to; code++) {
      if (font.hasGlyphForCodePoint(code)) map.set(code, subset.includeGlyph(font.glyphForCodePoint(code).id));
    }
  }
  const tables = readTables(new Uint8Array(subset.encode()));
  const original = readTables(bytes);
  const codes = [...map.keys()];

  const os2 = original.get('OS/2').slice();
  const os2View = new DataView(os2.buffer);
  os2View.setUint16(64, Math.min(...codes));
  os2View.setUint16(66, Math.max(...codes));
  // post format 3: the header without glyph names
  const post = original.get('post').slice(0, 32);
  new DataView(post.buffer).setUint32(0, 0x00030000);

  tables.set('cmap', cmapTable(map));
  tables.set('OS/2', os2);
  tables.set('post', post);
  tables.set('name', original.get('name'));
  return writeFont(tables);
}

const modulePath = (specifier) => fileURLToPath(import.meta.resolve(specifier));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const { source, target } of FONTS) {
    const bytes = subsetFont(new Uint8Array(readFileSync(modulePath(source))));
    writeFileSync(target, bytes);
    console.log(`${target}: ${bytes.length} bytes`);
  }
}
