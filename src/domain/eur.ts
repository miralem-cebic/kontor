// The lines of the Anlage EÜR that kontor can derive for the VAT cases of the epic #30 (#34): the income by the line of its VAT,
// the input tax paid and the VAT paid to or refunded by the tax office. A filling aid and an estimate, not tax advice; the
// other lines of the form (the expenses by kind, depreciation, private use) are R3 and are not here. Pure: the caller maps the
// records of the folder into the rows below (src/app/eur.ts).
//
// The rules, from the official instructions of the form 2026 (BMF letter of 1 September 2026, tests/fixtures/vat/eur-form-2026.ts):
// - Income counts when it is received ("im Zeitpunkt des Zuflusses", § 11 Abs. 1 EStG). A small business enters "ihre
//   vollständigen Betriebseinnahmen ... mit dem tatsächlich vereinnahmten Gesamtbetrag" in line 12, and the turnover not taxable
//   in Germany of it in line 13 too. Whether an invoice is a small business's follows the VAT status it was issued with: the
//   turnover of a regular period stays regular "unabhängig von deren Vereinnahmung" (instructions of line 12).
// - With regular VAT the net amounts go to line 15 ("umsatzsteuerpflichtige Betriebseinnahmen ... netto") or line 16
//   (tax-free, "nicht umsatzsteuerbar", 0 %, or "für die der Leistungsempfänger die Umsatzsteuer nach § 13b UStG schuldet"),
//   the VAT received to line 17. A payment counts its share of every part of the invoice; the shares are computed from the sum
//   paid so far, so that the payments of one invoice add up to it exactly (the rule of the cash basis in ustva.ts).
// - Line 58: "Die in Eingangsrechnungen enthaltenen und nach § 15 UStG abziehbaren Vorsteuerbeträge ... im Zeitpunkt ihrer
//   Bezahlung". "In Eingangsrechnungen ... aus Leistungen im Sinne des § 13b UStG sind keine Vorsteuerbeträge enthalten": the tax
//   owed under § 13b is no input tax paid. A small business has none.
// - Line 59: "Die aufgrund der Umsatzsteuervoranmeldungen ... an das Finanzamt gezahlte ... Umsatzsteuer": the prepayment of each
//   advance return (Kz 83), also the § 13b tax a small business pays with its return (§ 18 Abs. 4a UStG). A surplus refunded
//   is line 18. kontor records no payments to the tax office, so it assumes each return was paid or refunded on its due date.
//   "Eine innerhalb von 10 Tagen nach Beginn des Kj. fällige und entrichtete Umsatzsteuer-Vorauszahlung für das Vorjahr ist ...
//   im Vorjahr ... zu berücksichtigen" (`returnPaymentYear`).

import { cents, subtract, sum, type Cents } from './money';
import { comparePayments, proportion } from './payment';
import { taxParams } from './tax/params';
import type { EurLines } from './tax/params/types';

export type EurLineId = keyof EurLines;

/** The order of the lines on the form */
export const EUR_LINE_IDS: readonly EurLineId[] = ['smallBusinessIncome', 'smallBusinessNotTaxable', 'taxableIncome', 'taxFreeIncome', 'vatReceived', 'vatRefunded', 'inputTaxPaid', 'vatPaid'];

/* ---------- Input ---------- */

/** An issued invoice (not a cancellation) whose payments are income */
export interface EurInvoice {
  id: string;
  /** Issued as a small business: the whole amount received is line 12 */
  smallBusiness: boolean;
  /** A service whose place of supply is abroad: for a small business line 13 too */
  notTaxable: boolean;
  /** The net amounts and taxes by the line they go to with regular VAT; together they are the gross amount */
  parts: readonly { line: 'taxable' | 'taxFree'; net: Cents; tax: Cents }[];
}

export interface EurPayment {
  id: string;
  invoiceId: string;
  date: string;
  amount: Cents;
}

/** Income without an invoice of kontor (#31), already placed by the caller from its treatment and the VAT status of its day */
export interface EurPayout {
  id: string;
  date: string;
  amount: Cents;
  net: Cents;
  vat: Cents;
  /** `unplaced`: the platform collects the VAT, an open question of #30; the payout is in no line */
  line: 'smallBusiness' | 'smallBusinessNotTaxable' | 'taxable' | 'taxFree' | 'unplaced';
}

export interface EurExpense {
  id: string;
  /** The day of the payment */
  date: string;
  /** The German VAT on the receipt that is deductible on that day; 0 for a small business and for every other treatment */
  inputTax: Cents;
}

/** An advance return: its remaining prepayment (Kz 83), positive when paid, negative when refunded */
export interface EurReturn {
  id: string;
  /** The year of its period */
  periodYear: number;
  dueDate: string;
  prepayment: Cents;
}

export interface EurInput {
  year: number;
  invoices: readonly EurInvoice[];
  payments: readonly EurPayment[];
  payouts: readonly EurPayout[];
  expenses: readonly EurExpense[];
  returns: readonly EurReturn[];
}

/* ---------- Result ---------- */

/** A record behind the amount of a line, with what it adds to it */
export interface EurBooking {
  kind: 'payment' | 'payout' | 'expense' | 'return';
  id: string;
  amount: Cents;
}

export interface EurLine {
  id: EurLineId;
  zeile: number;
  kz: string;
  amount: Cents;
  /** One entry per record; their amounts add up to the line */
  bookings: EurBooking[];
}

export interface EurNotice {
  code: 'payoutPlatformVat';
  count: number;
  amount: Cents;
}

export interface EurResult {
  year: number;
  /** The year of the official form the lines were checked against; another year than `year` is said in the view */
  formYear: number;
  lines: EurLine[];
  notices: EurNotice[];
}

/* ---------- Computation ---------- */

/**
 * The year a payment to or from the tax office counts in, when it was made on its due date: the year of the due date, but the
 * year of the period for one due in the first days of the next year (`shortPeriodDays`, § 11 EStG). A due date that a weekend
 * moved past those days falls outside them.
 */
export function returnPaymentYear(r: Pick<EurReturn, 'periodYear' | 'dueDate'>, shortPeriodDays: number): number {
  const dueYear = Number(r.dueDate.slice(0, 4));
  const lastShortDay = `${r.periodYear + 1}-01-${String(shortPeriodDays).padStart(2, '0')}`;
  return dueYear === r.periodYear + 1 && r.dueDate <= lastShortDay ? r.periodYear : dueYear;
}

const inYear = (date: string, year: number): boolean => date.startsWith(`${year}-`);

/** The lines of the Anlage EÜR for a year */
export function eur(input: EurInput): EurResult {
  const { year } = input;
  const { formYear, lines: form, shortPeriodDays } = taxParams(year).eur;
  const rows: Record<EurLineId, EurBooking[]> = {
    smallBusinessIncome: [],
    smallBusinessNotTaxable: [],
    taxableIncome: [],
    taxFreeIncome: [],
    vatReceived: [],
    vatRefunded: [],
    inputTaxPaid: [],
    vatPaid: [],
  };
  /** Adds an amount to a line; amounts of the same record are added up, so every record is one booking */
  const add = (id: EurLineId, kind: EurBooking['kind'], recordId: string, amount: Cents) => {
    if (amount === 0) return;
    const list = rows[id];
    const last = list[list.length - 1];
    if (last && last.kind === kind && last.id === recordId) last.amount = cents(last.amount + amount);
    else list.push({ kind, id: recordId, amount });
  };

  // the payments of each invoice in their order, each with its share of every part (cumulative, so the shares add up)
  const byInvoice = new Map<string, EurPayment[]>();
  for (const p of input.payments) {
    const list = byInvoice.get(p.invoiceId);
    if (list) list.push(p);
    else byInvoice.set(p.invoiceId, [p]);
  }
  for (const inv of input.invoices) {
    const gross = sum(inv.parts.flatMap((p) => [p.net, p.tax]));
    if (gross <= 0) continue;
    let paid = 0;
    for (const payment of [...(byInvoice.get(inv.id) ?? [])].sort(comparePayments)) {
      const before = Math.min(paid, gross);
      paid += payment.amount;
      const after = Math.min(paid, gross);
      if (!inYear(payment.date, year)) continue;
      if (inv.smallBusiness) {
        const received = cents(after - before);
        add('smallBusinessIncome', 'payment', payment.id, received);
        if (inv.notTaxable) add('smallBusinessNotTaxable', 'payment', payment.id, received);
        continue;
      }
      for (const part of inv.parts) {
        const share = (amount: Cents) => subtract(proportion(amount, cents(after), gross), proportion(amount, cents(before), gross));
        add(part.line === 'taxable' ? 'taxableIncome' : 'taxFreeIncome', 'payment', payment.id, share(part.net));
        add('vatReceived', 'payment', payment.id, share(part.tax));
      }
    }
  }

  const unplaced: EurPayout[] = [];
  for (const p of input.payouts) {
    if (!inYear(p.date, year)) continue;
    switch (p.line) {
      case 'smallBusinessNotTaxable':
        add('smallBusinessNotTaxable', 'payout', p.id, p.amount);
        add('smallBusinessIncome', 'payout', p.id, p.amount);
        break;
      case 'smallBusiness':
        add('smallBusinessIncome', 'payout', p.id, p.amount);
        break;
      case 'taxable':
        add('taxableIncome', 'payout', p.id, p.net);
        add('vatReceived', 'payout', p.id, p.vat);
        break;
      case 'taxFree':
        add('taxFreeIncome', 'payout', p.id, p.net);
        break;
      case 'unplaced':
        unplaced.push(p);
        break;
    }
  }

  for (const e of input.expenses) if (inYear(e.date, year)) add('inputTaxPaid', 'expense', e.id, e.inputTax);

  for (const r of input.returns) {
    if (returnPaymentYear(r, shortPeriodDays) !== year) continue;
    if (r.prepayment > 0) add('vatPaid', 'return', r.id, r.prepayment);
    else add('vatRefunded', 'return', r.id, cents(-r.prepayment));
  }

  const notices: EurNotice[] = unplaced.length > 0 ? [{ code: 'payoutPlatformVat', count: unplaced.length, amount: sum(unplaced.map((p) => p.amount)) }] : [];
  return {
    year,
    formYear,
    lines: EUR_LINE_IDS.map((id) => ({ id, zeile: form[id].zeile, kz: form[id].kz, amount: sum(rows[id].map((b) => b.amount)), bookings: rows[id] })),
    notices,
  };
}
