// The filling aids of the area "Steuern" as PDF files (#35): the summary report, the advance return and the lines of the
// Anlage EÜR, each with the values as the view shows them, what kontor noticed, assumed and left out, and on every page the note
// that it is a filling aid and an estimate, not tax advice. The pages come from src/pdf/fillingAid.ts.

import type { CompanyFile } from '../data/types';
import { toLocalDate } from '../domain/dates';
import type { EurResult } from '../domain/eur';
import { cents, formatCents } from '../domain/money';
import { wholeEuros, type UstvaPeriod, type UstvaResult } from '../domain/ustva';
import { taxParams } from '../domain/tax/params';
import { ZM_PORTAL_URL, zmWholeEuros } from '../domain/zm';
import { currentLang, fmt, t, type MessageKey } from '../i18n';
import { saveFile } from '../lib/browser';
import { makeFillingAidPdf, type FillingAidSource } from '../pdf/fillingAid';
import { eurLineText, eurShownLines } from './eur';
import { ustvaFieldText, ustvaPeriodSlug } from './ustva';
import { ZM_NOTICE_TEXT, zmKindText, zmProblemText, type ZmView } from './zm';

const date = (iso: string): string => fmt(toLocalDate(iso), 'P');

/** "Oktober 2026" or "3. Quartal 2026" */
export const periodName = (p: UstvaPeriod): string => (p.kind === 'month' ? fmt(new Date(p.year, p.index - 1, 1), 'LLLL yyyy') : `${t('ustva.period.quarterName', { n: p.index })} ${p.year}`);

const created = (today: string) => ({ label: t('fillingAid.created'), value: date(today) });
const taxNumber = (company: CompanyFile) => (company.tax.taxNumber ? [{ label: t('fillingAid.taxNumber'), value: company.tax.taxNumber }] : []);
const listed = (title: MessageKey, items: readonly MessageKey[]): string[] => [t(title), ...items.map((k) => `– ${t(k)}`)];

const USTVA_NOT_COVERED: readonly MessageKey[] = [
  'ustva.notCovered.rates',
  'ustva.notCovered.reverseCharge',
  'ustva.notCovered.prepayments',
  'ustva.notCovered.refunds',
  'ustva.notCovered.corrections',
  'ustva.notCovered.cashBases',
  'ustva.notCovered.extension',
  'ustva.notCovered.otherCompanies',
  'ustva.notCovered.summaryReport',
];
const USTVA_ASSUMPTIONS: readonly MessageKey[] = ['ustva.assume.taxFree', 'ustva.assume.inputTax', 'ustva.assume.reverseCharge', 'ustva.assume.payouts', 'ustva.assume.customerCountry'];
const USTVA_NOTICE: Record<UstvaResult['notices'][number]['code'], MessageKey> = { supplyUnplaced: 'ustva.notice.supplyUnplaced', payoutPlatformVat: 'ustva.notice.payoutPlatformVat' };

/** The advance return of a period: one row per field shown, the base in whole euros as the form takes it, and the tax */
export function ustvaPdfSource(result: UstvaResult, company: CompanyFile, today: string): FillingAidSource {
  const lang = currentLang();
  const money = (c: number) => formatCents(cents(c), lang);
  return {
    company,
    lang,
    title: t('ustva.title'),
    subject: periodName(result.period),
    info: [{ label: t('fillingAid.period'), value: periodName(result.period) }, { label: t('fillingAid.dueDate'), value: date(result.dueDate) }, ...taxNumber(company), created(today)],
    headers: { key: t('ustva.col.kz'), name: t('ustva.col.description'), detail: t('ustva.col.base'), amount: t('ustva.col.tax') },
    rows: result.fields
      .filter((f) => f.shown)
      .map((f) => ({
        key: f.kz,
        name: ustvaFieldText(f.id),
        description: f.taxKz ? t('fillingAid.taxKz', { kz: f.taxKz }) : '',
        detail: f.base === null ? '' : money(wholeEuros(f.base) * 100),
        amount: f.tax === null ? '' : money(f.tax),
      })),
    totals: [],
    notes: [
      ...(result.mode === 'smallBusiness' ? [t('ustva.smallBusinessReverseCharge.text')] : [t(result.method === 'cash' ? 'ustva.method.cash' : 'ustva.method.accrual')]),
      ...result.notices.map((n) => t(USTVA_NOTICE[n.code], { n: n.count, amount: money(n.amount) })),
      ...listed('ustva.assumptions.title', USTVA_ASSUMPTIONS),
      ...listed('ustva.notCovered.title', USTVA_NOT_COVERED),
    ],
    fileName: [t('ustva.title'), ustvaPeriodSlug(result.period)],
  };
}

const ZM_NOT_COVERED: readonly MessageKey[] = ['zm.notCovered.other', 'zm.notCovered.annual', 'zm.notCovered.correction', 'zm.notCovered.otherCompanies'];

/** The summary report of a period: one row per recipient VAT ID and kind, the amount in whole euros as the portal takes it */
export function zmPdfSource(view: ZmView, company: CompanyFile, today: string): FillingAidSource {
  const { zm, check } = view;
  const lang = currentLang();
  const money = (c: number) => formatCents(cents(c), lang);
  const ownVatId = company.tax.vatId ? [{ label: t('fillingAid.vatId'), value: company.tax.vatId }] : [];
  const checkText = check === null ? null : check.consistent ? t('zm.check.ok', { amount: money(check.zm) }) : t('zm.check.differs', { zm: money(check.zm), ustva: money(check.ustva), difference: money(check.difference) });
  return {
    company,
    lang,
    title: t('zm.title'),
    subject: periodName(zm.period),
    info: [{ label: t('fillingAid.period'), value: periodName(zm.period) }, { label: t('fillingAid.dueDate'), value: date(zm.dueDate) }, ...ownVatId, created(today)],
    headers: { key: t('zm.col.country'), name: t('zm.col.vatId'), detail: '', amount: t('zm.col.amount') },
    rows: zm.lines.map((l) => ({
      key: l.country,
      name: l.vatId || t('zm.noId'),
      description: [zmKindText(l.kind), l.problem === null ? '' : zmProblemText(l.problem)].filter(Boolean).join(' · '),
      detail: '',
      amount: money(zmWholeEuros(l.base) * 100),
    })),
    totals: [{ label: t('fillingAid.zmTotal', { service: money(zm.total.service), supply: money(zm.total.supply) }), value: '', grand: false }],
    notes: [
      ...(zm.lines.length === 0 ? [t('zm.empty')] : []),
      ...zm.problems.map((p) => t(p.source === 'payout' ? 'zm.problems.payoutItem' : 'zm.problems.item', { number: p.number, text: zmProblemText(p.code) })),
      ...(checkText ? [`${t('zm.check.title')}: ${checkText}`] : []),
      ...zm.notices.map((n) => t(ZM_NOTICE_TEXT[n.code], { n: n.count, amount: money(n.amount), limit: money(taxParams(zm.period.year).summaryReport.monthlySupplyLimit) })),
      t('fillingAid.zmPortal', { url: ZM_PORTAL_URL }),
      ...listed('zm.notCovered.title', ZM_NOT_COVERED),
    ],
    fileName: [t('fillingAid.zmFile'), ustvaPeriodSlug(zm.period)],
  };
}

const EUR_ASSUMPTIONS: readonly MessageKey[] = ['eur.assume.income', 'eur.assume.smallBusiness', 'eur.assume.reverseCharge', 'eur.assume.returns'];
const EUR_NOT_COVERED: readonly MessageKey[] = ['eur.notCovered.otherLines', 'eur.notCovered.annualReturn', 'eur.notCovered.extension', 'eur.notCovered.refunds'];

/** The lines of the Anlage EÜR of a year, in euros and cents as the form takes them */
export function eurPdfSource(result: EurResult, company: CompanyFile, today: string): FillingAidSource {
  const lang = currentLang();
  const small = company.tax.vat.kind === 'smallBusiness';
  return {
    company,
    lang,
    title: t('eur.title'),
    subject: String(result.year),
    info: [{ label: t('fillingAid.year'), value: String(result.year) }, ...taxNumber(company), created(today)],
    headers: { key: t('eur.col.zeile'), name: t('eur.col.description'), detail: t('eur.col.kz'), amount: t('eur.col.amount') },
    rows: eurShownLines(result, small).map((l) => ({ key: String(l.zeile), name: eurLineText(l.id), description: '', detail: l.kz, amount: formatCents(l.amount, lang) })),
    totals: [],
    notes: [
      ...(result.formYear !== result.year ? [t('eur.otherForm', { form: result.formYear, year: result.year })] : []),
      ...result.notices.map((n) => t('eur.notice.payoutPlatformVat', { n: n.count, amount: formatCents(n.amount, lang) })),
      ...listed('ustva.assumptions.title', EUR_ASSUMPTIONS),
      ...listed('ustva.notCovered.title', EUR_NOT_COVERED),
    ],
    fileName: [t('fillingAid.eurFile'), String(result.year)],
  };
}

/** Renders a filling aid and saves it through the browser's download */
export async function saveFillingAidPdf(source: FillingAidSource): Promise<void> {
  const pdf = await makeFillingAidPdf(source);
  saveFile(pdf.bytes, pdf.fileName, 'application/pdf');
}
