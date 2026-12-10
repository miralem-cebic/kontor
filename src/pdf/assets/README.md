# Files embedded in the PDFs

| File | Source | Licence |
| --- | --- | --- |
| `sRGB-v2-magic.icc` | [Compact ICC Profiles](https://github.com/saucecontrol/Compact-ICC-Profiles), `profiles/sRGB-v2-magic.icc` (736 bytes, SHA-256 `af4efe28f6d311799865f325ba39184a2e978b113ca74124d60af7de22b105f4`) | CC0 1.0 (public domain) |
| `Inter-Regular.subset.ttf`, `Inter-SemiBold.subset.ttf` | Subsets of `Inter_400Regular.ttf` and `Inter_600SemiBold.ttf` (Inter 4.001) from the npm package `@expo-google-fonts/inter`, which takes them from Google Fonts | SIL Open Font License 1.1 |

The ICC profile is the output intent of every PDF (sRGB), which PDF/A requires; see `src/pdf/render.ts` and ADR 0005.

## The font subsets

The full fonts are 340 KB each and were more than a third of the app's script (#98). `scripts/subset-pdf-fonts.mjs` (`npm run fonts:subset`) keeps only the characters in its `RANGES`, about 1,400 per font, at about 100 KB each:

- Latin for the languages of Europe (Basic Latin, Latin-1, Latin Extended-A and -B, ẞ, Latin Extended Additional with Welsh and Vietnamese), combining accents, Greek and Cyrillic;
- punctuation and spaces (dashes, typographic quotes, bullet, ellipsis, the narrow no-break space of formatted numbers), superscripts and subscripts, currency symbols with €, letterlike symbols, number forms, arrows, mathematical operators, geometric shapes, ✓ and ✗.

A character outside the subset appears as an empty box; the PDF preview names such characters (`missing` in `renderPdf`). `tests/unit/pdfAssets.test.ts` checks that the subsets cover every character in the source of the app plus a sample of names, addresses, numbers and dates, that every glyph has the outline and width of the full font, and that the committed files are exactly what the script makes from the package fonts.

The subsets have no OpenType layout tables (GSUB, GPOS). pdf-lib places each glyph by its advance width and never applies GPOS kerning, so that changes nothing; what the PDFs lose are the contextual alternates of GSUB (`calt`): "->" stays a hyphen and a greater-than sign instead of becoming an arrow, and a hyphen or colon between capitals or digits keeps its normal height.

After an update of `@expo-google-fonts/inter`, or after changing `RANGES`, run `npm run fonts:subset` and commit the two files; the unit test fails until then. Inter's copyright and licence stay in the `name` table of the subsets; the licence text is in the package (`LICENSE_FONT`).
