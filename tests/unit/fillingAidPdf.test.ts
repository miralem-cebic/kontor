import { PDFDocument } from '@cantoo/pdf-lib';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildEur } from '../../src/app/eur';
import { eurPdfSource, periodName, ustvaPdfSource, zmPdfSource } from '../../src/app/fillingAidPdf';
import { buildUstva } from '../../src/app/ustva';
import { buildZm } from '../../src/app/zm';
import { makeContact, makeExpense, makeInvoice } from '../../src/data/schema';
import type { DocumentFile, InvoiceFile } from '../../src/data/types';
import type { DocumentId } from '../../src/data/ids';
import { basisPoints, cents } from '../../src/domain/money';
import { fillingAidContent, makeFillingAidPdf } from '../../src/pdf/fillingAid';
import { usePrefs } from '../../src/store/prefs';
import { sampleAccount, sampleCompany, sampleContact, sampleExpense, sampleInvoice, sampleIssued, sampleProfile } from './fixtures';

// The filling aids as PDF files (#35): what each page says, and that it renders with every character of its fonts.

beforeEach(() => usePrefs.setState({ language: 'de' }));

const COMPANY = sampleCompany();
const ACCOUNT_ID = COMPANY.bank.defaultAccountId;
const TODAY = '2027-01-20';
const LABEL = 'Ausfüllhilfe und Schätzung aus deinen Daten in kontor, keine Steuerberatung.';
const irish = makeContact(sampleContact({ name: 'Apps Ireland Ltd', address: { street: 'Main Street 1', postalCode: 'D01', city: 'Dublin', country: 'IE' }, vatId: 'IE6388047V' }));
// 1,362.50 € net, a reverse charge to Ireland, performed in October 2026
const service: InvoiceFile = {
  ...makeInvoice(irish.id, ACCOUNT_ID, sampleInvoice({ taxTreatment: 'reverseCharge' }), null),
  issued: sampleIssued('RE-2026-0001', { snapshot: { company: sampleProfile(), customer: irish, account: sampleAccount() } }),
};
const docs = (...list: DocumentFile[]): Map<DocumentId, DocumentFile> => new Map(list.map((d) => [d.id, d]));
const none = new Map<string, never>();
const Q4 = { year: 2026, kind: 'quarter', index: 4 } as const;

describe('the summary report as PDF', () => {
  // built in each test, after the language is set
  const source = () => zmPdfSource(buildZm(COMPANY, docs(service), none, none, Q4)!, COMPANY, TODAY);

  it('one row per recipient VAT ID with the country, the kind and the amount in whole euros as the portal takes it', () => {
    const src = source();
    expect(src.rows).toEqual([{ key: 'IE', name: 'IE6388047V', description: 'Sonstige Leistung', detail: '', amount: '1.363,00\u00a0€' }]);
    expect(src.subject).toBe('4. Quartal 2026');
    expect(src.info).toEqual([
      { label: 'Zeitraum', value: '4. Quartal 2026' },
      { label: 'Fällig am', value: '25.01.2027' },
      { label: 'USt-IdNr.', value: COMPANY.tax.vatId },
      { label: 'Erstellt am', value: '20.01.2027' },
    ].filter((r) => r.value));
  });

  it('names the check against Kz 21, the portal (https) and what is not covered', () => {
    const src = source();
    expect(src.notes.some((n) => n.startsWith('Abgleich mit der Umsatzsteuer-Voranmeldung: '))).toBe(true);
    expect(src.notes.some((n) => n.includes('https://online.portal.bzst.de'))).toBe(true);
    expect(src.notes).toContain('Nicht abgedeckt');
  });

  it('renders as a PDF with every character, labelled as a filling aid on every page', async () => {
    const src = source();
    const content = fillingAidContent(src);
    expect(content).toMatchObject({ watermark: null, recipient: [], intro: LABEL, footer: { text: LABEL, columns: [] } });
    const pdf = await makeFillingAidPdf(src, new Date('2027-01-20T10:00:00Z'));
    expect(Buffer.from(pdf.bytes.slice(0, 5)).toString('latin1')).toBe('%PDF-');
    expect(pdf.missing).toEqual([]);
    expect(pdf.fileName).toBe('Zusammenfassende-Meldung_2026-Q4.pdf');
    const doc = await PDFDocument.load(pdf.bytes, { updateMetadata: false });
    expect(doc.getTitle()).toBe(`Zusammenfassende Meldung (ZM) – 4. Quartal 2026 – ${COMPANY.name}`);
    expect(doc.getSubject()).toBe(LABEL);
  });
});

describe('the advance return as PDF', () => {
  it('one row per field shown: the base in whole euros, the tax, and the number of the tax column where it has its own', () => {
    const fee = makeExpense({ ...sampleExpense({ date: '2026-10-16', gross: cents(9_900), taxTreatment: 'euReverseCharge', vatRate: basisPoints(1_900) }), accountId: null, supplierId: null });
    const r = buildUstva(COMPANY, docs(service), none, new Map([[fee.id, fee]]), Q4)!;
    const src = ustvaPdfSource(r, COMPANY, TODAY);
    expect(src.rows.find((row) => row.key === '46')).toMatchObject({ description: 'Steuer in Kz 47', detail: '99,00\u00a0€', amount: '18,81\u00a0€' });
    expect(src.rows.find((row) => row.key === '21')).toMatchObject({ detail: '1.362,00\u00a0€', amount: '' });
    expect(src.info.map((i) => i.label)).toEqual(['Zeitraum', 'Fällig am', 'Steuernummer', 'Erstellt am']);
    expect(src.fileName).toEqual(['Umsatzsteuer-Voranmeldung', '2026-Q4']);
  });
});

describe('the Anlage EÜR as PDF', () => {
  it('one row per line with its row, its Kennzahl and the amount in euros and cents; another year says which form the lines are from', async () => {
    const telekom = makeExpense({ ...sampleExpense(), accountId: null, supplierId: null });
    const r = buildEur(COMPANY, docs(), none, new Map([[telekom.id, telekom]]), 2027, '2027-12-31')!;
    const src = eurPdfSource(r, COMPANY, TODAY);
    expect(src.rows.map((row) => [row.key, row.detail])).toEqual([
      ['15', '112'],
      ['17', '140'],
      // the input tax of the expense of October 2026 makes the return of Q4 a surplus, refunded on its due date in 2027
      ['18', '141'],
      ['58', '185'],
      ['59', '186'],
    ]);
    expect(src.notes[0]).toBe('Die Zeilen und Kennzahlen sind die des amtlichen Formulars 2026. Prüfe sie gegen das Formular 2027.');
    const pdf = await makeFillingAidPdf(src);
    expect(pdf.missing).toEqual([]);
    expect(pdf.fileName).toBe('Anlage-EUER-Umsatzsteuer_2027.pdf');
  });
});

describe('periodName', () => {
  it('names a month and a quarter in the language of the interface', () => {
    expect(periodName({ year: 2026, kind: 'month', index: 10 })).toBe('Oktober 2026');
    expect(periodName(Q4)).toBe('4. Quartal 2026');
  });
});
