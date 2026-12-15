import fontkit from '@cantoo/fontkit';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pdfAssets } from '../../src/pdf/assets';
// @ts-expect-error -- a plain Node script without type declarations
import { FONTS, subsetFont } from '../../scripts/subset-pdf-fonts.mjs';

const require = createRequire(import.meta.url);
const packageFont = (source: string) => new Uint8Array(readFileSync(require.resolve(source)));

/** Every character in the source of the app: the interface texts, the PDF texts, units, symbols */
function sourceCharacters(dir = 'src'): Set<string> {
  const chars = new Set<string>();
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceCharacters(path).forEach((c) => chars.add(c));
    else if (/\.tsx?$/.test(name)) for (const c of readFileSync(path, 'utf8')) chars.add(c);
  }
  return chars;
}

/** What names, addresses, numbers and dates on a document need beyond the source */
const DOCUMENT_TEXT = [
  'ÄÖÜäöüßẞ €£¥ – — ‚‘’ „“” «» ‹› … • · ° § × ÷ ± − ½ ¼ ² ³ ™ ® © № ✓',
  '\u00a0\u2009\u202f', // the spaces of formatted numbers and dates
  'Łódź Řehoř Ștefan Țepeș İstanbul ğış Ærøskøbing Þórsdóttir Nguyễn Văn Đức',
  'Ελληνικά Αθήνα Български София Українська Київ',
].join(' ');

describe('pdf assets', () => {
  it('decodes the fonts and the ICC profile', () => {
    const { regular, semiBold, srgb } = pdfAssets();
    // a TrueType font starts with the version 1.0 (0x00010000), an ICC profile has "acsp" at offset 36
    expect([...regular.slice(0, 4)]).toEqual([0, 1, 0, 0]);
    expect([...semiBold.slice(0, 4)]).toEqual([0, 1, 0, 0]);
    expect(new TextDecoder().decode(srgb.slice(36, 40))).toBe('acsp');
    expect(srgb.length).toBe(736);
  });

  // #98: the two full fonts (340 KB each) were more than a third of the script
  it('embeds subsets of Inter, not the full fonts', () => {
    const { regular, semiBold } = pdfAssets();
    expect(regular.length).toBeLessThan(120_000);
    expect(semiBold.length).toBeLessThan(120_000);
  });

  it('covers every character of the app and of names, addresses, numbers and dates', () => {
    const { regular, semiBold } = pdfAssets();
    const needed = new Set([...sourceCharacters(), ...DOCUMENT_TEXT].filter((c) => !/[\t\n\r]/.test(c)));
    for (const bytes of [regular, semiBold]) {
      const font = fontkit.create(bytes);
      expect([...needed].filter((c) => !font.hasGlyphForCodePoint(c.codePointAt(0) ?? 0))).toEqual([]);
    }
  });

  it('keeps the outlines and widths of the full fonts', () => {
    const { regular, semiBold } = pdfAssets();
    for (const [bytes, { source }] of [
      [regular, FONTS[0]],
      [semiBold, FONTS[1]],
    ] as const) {
      const subset = fontkit.create(bytes);
      const full = fontkit.create(packageFont(source));
      expect(subset.unitsPerEm).toBe(full.unitsPerEm);
      expect(subset.ascent).toBe(full.ascent);
      expect(subset.descent).toBe(full.descent);
      expect(subset.familyName).toBe(full.familyName);
      expect(subset.copyright).toBe(full.copyright);
      const differ = subset.characterSet.filter((code) => {
        const [a, b] = [subset.glyphForCodePoint(code), full.glyphForCodePoint(code)];
        return a.advanceWidth !== b.advanceWidth || a.path.toSVG() !== b.path.toSVG();
      });
      expect(subset.characterSet.length).toBeGreaterThan(1000);
      expect(differ).toEqual([]);
    }
  });

  it('are exactly what scripts/subset-pdf-fonts.mjs makes from the package fonts', () => {
    for (const { source, target } of FONTS as { source: string; target: string }[]) {
      expect(Buffer.from(subsetFont(packageFont(source))).equals(readFileSync(target))).toBe(true);
    }
  });
});
