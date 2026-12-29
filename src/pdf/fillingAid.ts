import type { CompanyProfile } from '../domain/company';
import { tIn, type Lang } from '../i18n';
import { pdfAssets } from './assets';
import { pdfFileName, type DocumentContent, type InfoRow, type TotalRow } from './content';
import type { DocumentPdf } from './documentPdf';
import { renderPdf } from './render';

// A filling aid as a PDF (#35): the values of a return or a report as kontor computed them, to keep with the records or to type
// into the portal of the tax office from paper. It uses the page of the documents (layout.ts) without an address and without a
// bank footer, and says on every page that it is a filling aid and an estimate, not tax advice.

/** One row: a key (a Kennzahl, a line of the form, a country), what it is, a detail and the amount */
export interface FillingAidRow {
  key: string;
  name: string;
  /** A second line below the name, for example the number of the tax column; empty when there is none */
  description: string;
  detail: string;
  amount: string;
}

export interface FillingAidSource {
  company: Pick<CompanyProfile, 'name' | 'address'>;
  lang: Lang;
  /** "Umsatzsteuer-Voranmeldung", "Zusammenfassende Meldung", … */
  title: string;
  /** What the values are for, for example the period */
  subject: string;
  info: InfoRow[];
  headers: { key: string; name: string; detail: string; amount: string };
  rows: FillingAidRow[];
  totals: TotalRow[];
  /** Paragraphs after the table: what kontor assumed and what it left out */
  notes: string[];
  /** The parts of the file name, joined like those of the documents */
  fileName: string[];
}

export function fillingAidContent(src: FillingAidSource): DocumentContent {
  const { company, lang, title } = src;
  const label = tIn(lang, 'fillingAid.label');
  return {
    lang,
    watermark: null,
    letterhead: company.name,
    senderLine: [company.name, company.address.street, `${company.address.postalCode} ${company.address.city}`].join(' · '),
    recipient: [],
    info: src.info,
    title,
    subject: src.subject,
    intro: label,
    organiser: null,
    table: {
      headers: { pos: src.headers.key, name: src.headers.name, quantity: '', unit: '', price: src.headers.detail, rate: '', total: src.headers.amount },
      showRate: false,
      rows: src.rows.map((r) => ({ pos: r.key, name: r.name, description: r.description, quantity: '', unit: '', price: r.detail, rate: '', total: r.amount })),
      groups: [],
      summary: null,
    },
    totals: src.totals,
    notes: src.notes,
    closing: '',
    footer: { text: label, columns: [] },
    runningHead: [title, src.subject].join(' · '),
    pageLabel: tIn(lang, 'pdf.page'),
    meta: { title: [title, src.subject, company.name].join(' – '), author: company.name, subject: label, fileName: pdfFileName(src.fileName) },
  };
}

export async function makeFillingAidPdf(src: FillingAidSource, now: Date = new Date()): Promise<DocumentPdf> {
  const content = fillingAidContent(src);
  const pdf = await renderPdf(content, pdfAssets(), null, now);
  return { ...pdf, fileName: content.meta.fileName };
}
