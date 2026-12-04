// The lines of the Anlage EÜR for the VAT cases (#34): the records of the open company, mapped into the rows the domain computes
// the lines from (src/domain/eur.ts), the values as they are copied into the form, and the CSV file. A filling aid and an
// estimate, not tax advice.

import { encodeCsv, num } from '../data/export/csv';
import type { DocumentId } from '../data/ids';
import type { CompanyFile, DocumentFile, ExpenseFile, PaymentFile, PayoutFile } from '../data/types';
import { isInvoice } from '../data/types';
import { eur, type EurBooking, type EurExpense, type EurInvoice, type EurLine, type EurLineId, type EurPayout, type EurResult, type EurReturn } from '../domain/eur';
import { expenseTaxEffect } from '../domain/expense';
import { effectiveTaxTreatment, invoiceTotals } from '../domain/invoice';
import { toDecimalString, type Cents } from '../domain/money';
import { payoutNet, payoutVat } from '../domain/payout';
import { periodEnd, type UstvaPeriod } from '../domain/ustva';
import { ZERO_RATE } from '../domain/vat';
import { t, type MessageKey } from '../i18n';
import { saveFile } from '../lib/browser';
import type { Table } from './csvExport';
import { buildUstva, ustvaPeriodSlug, ustvaTerms, type UstvaBookingSources, type UstvaRecords } from './ustva';
import { smallBusinessOn } from './vatStatus';

/** The periods whose advance returns can be paid in the year: those of the year and the last ones of the year before (§ 11 EStG) */
function returnPeriods(year: number, kind: 'month' | 'quarter'): UstvaPeriod[] {
  const of = (y: number, indexes: readonly number[]): UstvaPeriod[] => indexes.map((index) => ({ year: y, kind, index }));
  const all = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  return kind === 'month' ? [...of(year - 1, [11, 12]), ...of(year, all(12))] : [...of(year - 1, [4]), ...of(year, all(4))];
}

/**
 * The lines of the Anlage EÜR of a year for the open company. Null without a company. The invoices count with the VAT status
 * they were issued with, a payout and an expense with the status of the day of the payment. The advance returns are those
 * kontor computes (src/app/ustva.ts) for the periods that have ended by `today`, in the period of the company's terms (a
 * quarter for a small business, § 18 Abs. 2 UStG), each taken as paid or refunded on its due date.
 */
export function buildEur(
  company: CompanyFile | null,
  documents: ReadonlyMap<DocumentId, DocumentFile>,
  payments: ReadonlyMap<string, PaymentFile>,
  expenses: ReadonlyMap<string, ExpenseFile>,
  year: number,
  today: string,
  records: UstvaRecords = {},
): EurResult | null {
  if (!company) return null;
  const smallOn = smallBusinessOn(company, documents.values());

  const invoices: EurInvoice[] = [];
  for (const d of documents.values()) {
    if (!isInvoice(d) || d.issued === null || d.deletedAt || d.cancels !== null) continue;
    const smallBusiness = d.issued.snapshot.company.tax.vat.kind === 'smallBusiness';
    const treatment = effectiveTaxTreatment(d.taxTreatment, smallBusiness);
    const customerCountry = d.issued.snapshot.customer.address?.country ?? null;
    // a service not taxable in Germany: its place of supply is abroad (§ 3a UStG)
    const notTaxable = treatment === 'notTaxable' || (treatment === 'reverseCharge' && customerCountry !== 'DE');
    const parts = invoiceTotals(d, smallBusiness).byRate.map(({ rate, net, tax }) => ({ line: treatment === 'standard' && rate !== ZERO_RATE ? ('taxable' as const) : ('taxFree' as const), net, tax }));
    invoices.push({ id: d.id, smallBusiness, notTaxable, parts });
  }

  const paymentRows = [...payments.values()].filter((p) => p.deletedAt === null).map((p) => ({ id: p.id, invoiceId: p.invoiceId, date: p.date, amount: p.amount }));

  const payoutRows: EurPayout[] = [];
  for (const p of (records.payouts ?? new Map<string, PayoutFile>()).values()) {
    if (p.deletedAt !== null) continue;
    const row = { id: p.id, date: p.date, amount: p.amount, net: payoutNet(p), vat: payoutVat(p) };
    switch (p.taxTreatment) {
      case 'platformCollectsVat':
        payoutRows.push({ ...row, line: 'unplaced' });
        break;
      case 'smallBusiness':
        payoutRows.push({ ...row, line: 'smallBusiness' });
        break;
      case 'domesticTaxed':
        payoutRows.push({ ...row, line: 'taxable' });
        break;
      case 'euB2bNotTaxable':
      case 'thirdCountryB2bNotTaxable':
        payoutRows.push({ ...row, line: smallOn(p.date) ? 'smallBusinessNotTaxable' : 'taxFree' });
        break;
    }
  }

  const expenseRows: EurExpense[] = [...expenses.values()].filter((e) => e.deletedAt === null).map((e) => ({ id: e.id, date: e.date, inputTax: expenseTaxEffect(e, smallOn(e.date)).inputTax }));

  // the advance returns; a business that files once a year has none
  const terms = ustvaTerms(company, documents);
  const returns: EurReturn[] = [];
  if (terms?.period !== 'yearly') {
    for (const period of returnPeriods(year, terms?.period === 'monthly' ? 'month' : 'quarter')) {
      if (periodEnd(period) > today) continue;
      const r = buildUstva(company, documents, payments, expenses, period, records);
      const prepayment = r?.fields.find((f) => f.id === 'remainingPrepayment')?.tax;
      if (r && prepayment) returns.push({ id: ustvaPeriodSlug(period), periodYear: period.year, dueDate: r.dueDate, prepayment });
    }
  }

  return eur({ year, invoices, payments: paymentRows, payouts: payoutRows, expenses: expenseRows, returns });
}

/** What a booking is called in the list behind an amount: the invoice and the day of a payment, the payer and day of a payout, the supplier of an expense, the period of a return */
export function eurBookingLabel(b: EurBooking, src: UstvaBookingSources & { payments: ReadonlyMap<string, PaymentFile> }): string {
  switch (b.kind) {
    case 'payment': {
      const p = src.payments.get(b.id);
      const inv = p ? [...src.documents.values()].find((d) => d.id === p.invoiceId) : undefined;
      return p ? `${inv && isInvoice(inv) ? (inv.issued?.number ?? inv.id) : '?'}, ${p.date}` : b.id;
    }
    case 'payout': {
      const p = src.payouts.get(b.id);
      return p ? `${src.contacts.get(p.payerId)?.name ?? '?'}, ${p.date}` : b.id;
    }
    case 'expense': {
      const e = src.expenses.get(b.id);
      return e ? `${e.supplier}, ${e.date}` : b.id;
    }
    case 'return':
      return b.id;
  }
}

/** The value of a line as it is typed into the form: euros and cents with a decimal comma and no grouping ("1234,56") */
export const eurCopyValue = (amount: Cents): string => toDecimalString(amount).replace('.', ',');

const LINE_TEXT: Record<EurLineId, MessageKey> = {
  smallBusinessIncome: 'eur.line.smallBusinessIncome',
  smallBusinessNotTaxable: 'eur.line.smallBusinessNotTaxable',
  taxableIncome: 'eur.line.taxableIncome',
  taxFreeIncome: 'eur.line.taxFreeIncome',
  vatReceived: 'eur.line.vatReceived',
  vatRefunded: 'eur.line.vatRefunded',
  inputTaxPaid: 'eur.line.inputTaxPaid',
  vatPaid: 'eur.line.vatPaid',
};
export const eurLineText = (id: EurLineId): string => t(LINE_TEXT[id]);

/** The lines a company sees always: those of its VAT status; the others only with an amount */
const MAIN_LINES: Record<'smallBusiness' | 'regular', readonly EurLineId[]> = {
  smallBusiness: ['smallBusinessIncome', 'vatPaid'],
  regular: ['taxableIncome', 'vatReceived', 'inputTaxPaid', 'vatPaid'],
};

export const eurShownLines = (result: EurResult, smallBusiness: boolean): EurLine[] =>
  result.lines.filter((l) => l.amount !== 0 || MAIN_LINES[smallBusiness ? 'smallBusiness' : 'regular'].includes(l.id));

/** The shown lines as a table for a spreadsheet, with the note that it is a filling aid as the last line */
export function eurTable(result: EurResult, smallBusiness: boolean): Table {
  return {
    header: [t('eur.csv.zeile'), t('eur.csv.kz'), t('eur.csv.description'), t('eur.csv.amount')],
    rows: [...eurShownLines(result, smallBusiness).map((l) => [num(String(l.zeile)), l.kz, eurLineText(l.id), num(eurCopyValue(l.amount))]), ['', '', t('eur.estimate'), '']],
  };
}

/** Saves the lines as a CSV file through the browser's download */
export function exportEurCsv(result: EurResult, smallBusiness: boolean): void {
  const table = eurTable(result, smallBusiness);
  saveFile(encodeCsv(table.header, table.rows), `kontor-anlage-euer-${result.year}.csv`, 'text/csv');
}

