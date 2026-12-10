import fontkit from '@cantoo/fontkit';
import { PDFDict, PDFDocument, PDFFont, PDFName } from '@cantoo/pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeContact, makeInvoice } from '../../src/data/schema';
import type { BankAccount } from '../../src/data/types';
import { DOCUMENT_LIMITS } from '../../src/domain/document';
import { pdfAssets } from '../../src/pdf/assets';
import { documentContent } from '../../src/pdf/content';
import { makeDocumentPdf, type PdfSource } from '../../src/pdf/documentPdf';
import { layoutDocument } from '../../src/pdf/layout';
import { fontMetrics } from '../../src/pdf/render';
import { sampleCompany, sampleContact, sampleInvoice, sampleLine } from './fixtures';

const company = sampleCompany();
const customer = makeContact(sampleContact());
const account = company.bank.accounts[0] as BankAccount;
const source = (over: Parameters<typeof sampleInvoice>[0] = {}): PdfSource => ({
  company,
  document: makeInvoice(customer.id, account.id, sampleInvoice(over), null),
  customer,
  account,
  organiser: null,
  lang: 'de',
  number: null,
});
/** A 1×1 PNG */
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

const WORDS = ['Konzeption', 'Gestaltung', 'Umsetzung', 'Abstimmung', 'Prüfung', 'Anpassung', 'Dokumentation', 'Schulung', 'Überarbeitung', 'Freigabe'];
/** An invoice with the most lines a document may have, each with its own 250-character description */
const longInvoice = (): PdfSource =>
  source({
    lines: Array.from({ length: DOCUMENT_LIMITS.lines }, (_, i) =>
      sampleLine({ name: `Leistung ${i + 1}`, description: Array.from({ length: 40 }, (_, w) => `${WORDS[(i * 7 + w * 3) % WORDS.length]} ${i + w}`).join(' ').slice(0, 250) }),
    ),
  });

/** The fonts of a PDF as renderPdf embeds them */
async function embeddedFonts() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const { regular, semiBold } = pdfAssets();
  return { regular: await doc.embedFont(regular, { subset: true }), bold: await doc.embedFont(semiBold, { subset: true }) };
}

describe('makeDocumentPdf', () => {
  it('writes a PDF with the metadata, the subset fonts and the sRGB output intent', async () => {
    const pdf = await makeDocumentPdf(source(), { type: 'png', bytes: PNG }, new Date('2026-10-24T10:00:00Z'));
    expect(latin1(pdf.bytes.slice(0, 5))).toBe('%PDF-');
    expect(pdf.fileName).toBe('Rechnungsentwurf_2026-10-31_Kunde-GmbH.pdf');
    expect(pdf.missing).toEqual([]);
    const doc = await PDFDocument.load(pdf.bytes, { updateMetadata: false });
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe('Rechnungsentwurf – Kunde GmbH – 31.10.2026');
    expect(doc.getAuthor()).toBe('Muster Design');
    expect(doc.getCreator()).toBe('kontor');
    expect(doc.getCreationDate()?.toISOString()).toBe('2026-10-24T10:00:00.000Z');
    expect(doc.catalog.get(PDFName.of('Lang'))?.toString()).toBe('(de-DE)');
    expect(doc.catalog.get(PDFName.of('OutputIntents'))).toBeDefined();
    // both fonts are embedded (FontFile2), and only as the subset the document uses: far smaller than 2 × 340 KB
    const descriptors = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.has(PDFName.of('FontFile2')));
    expect(descriptors).toHaveLength(2);
    expect(pdf.bytes.length).toBeLessThan(40_000);
  });

  it('reports characters the font cannot show', async () => {
    const pdf = await makeDocumentPdf(source({ subject: 'Website 中文 und Ελληνικά' }), null);
    expect(pdf.missing).toEqual(['中', '文']);
  });
});

// #90: the layout measured every text again with the font, and a 200-line invoice took 5 to 8 s on the main thread
describe('measuring text', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks the font for the width of each text only once per document', async () => {
    const width = vi.spyOn(PDFFont.prototype, 'widthOfTextAtSize');
    await makeDocumentPdf(longInvoice(), null);
    const asked = width.mock.calls.map(([text], i) => `${(width.mock.contexts[i] as PDFFont).name}|${text}`);
    expect(asked.length).toBeGreaterThan(1000);
    expect(asked.length - new Set(asked).size).toBe(0);
  });

  it('measures exactly as pdf-lib does, at any size', async () => {
    const fonts = await embeddedFonts();
    const metrics = fontMetrics(fonts);
    for (const text of ['Rechnung', 'Gesamtbetrag 1.234,56 €', 'Ärger über Öl – „Grüße“ …', '']) {
      for (const size of [7, 8.5, 10.5, 110]) {
        expect(metrics.width(text, 'regular', size)).toBe(fonts.regular.widthOfTextAtSize(text, size));
        expect(metrics.width(text, 'bold', size)).toBe(fonts.bold.widthOfTextAtSize(text, size));
        // the second time from the cache
        expect(metrics.width(text, 'bold', size)).toBe(fonts.bold.widthOfTextAtSize(text, size));
      }
    }
  });

  it('lays out an invoice with 200 lines within the budget', async () => {
    const fonts = await embeddedFonts();
    const content = documentContent(longInvoice());
    const start = performance.now();
    const layout = layoutDocument(content, fontMetrics(fonts), { logo: false });
    const elapsed = performance.now() - start;
    expect(layout.pages.length).toBeGreaterThan(20);
    // about 0.1 s; without the cache and with the full fonts it took several seconds
    expect(elapsed).toBeLessThan(1_000);
    // and exactly the layout of measuring every text anew
    expect(layout).toEqual(layoutDocument(content, { width: (text, font, size) => fonts[font].widthOfTextAtSize(text, size) }, { logo: false }));
  });
});
