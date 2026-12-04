// Expenses (Ausgaben): what the business paid for, with the day the money left, the gross amount, the VAT rate on the
// receipt, the account it was paid from and a category. kontor works on the cash basis (EÜR, § 11 EStG): the date is the
// day of the payment. The expense form edits a draft of plain strings; `readExpense` checks it and turns it into a profile.
//
// The tax treatment (#32) is chosen by the person from the receipt, never guessed from the name of the supplier
// (the decision flow of the epic #30 is the help text of the form). An estimate for orientation, not tax advice:
//   domestic         German VAT on the receipt: input tax (UStVA Kz 66); a small business has none, the gross amount is the expense.
//   euReverseCharge  A service of a supplier in another EU state without VAT, for which the recipient owes the tax
//                    (§ 13b Abs. 1 and Abs. 5 Satz 1 UStG): Kz 46/47, and the same tax as input tax in Kz 67 (§ 15 Abs. 1
//                    Satz 1 Nr. 4). A small business owes it too, files an advance return for that period (§ 18 Abs. 4a)
//                    and deducts nothing.
//   thirdCountry     A service of a supplier established outside the EU without VAT (§ 13b Abs. 2 Nr. 1): Kz 84/85 and Kz 67,
//                    otherwise as above.
//   noVat            No VAT at all, or the VAT of the supplier's own country: the gross amount is the expense.
// The tax owed under § 13b is computed by kontor: the rate (19 % unless the receipt needs 7 %) on the amount paid, which is
// the net amount because the supplier charged no VAT. When it arises decides the period of the advance return, not the day
// of the payment (`expenseTaxDate`). Read at https://www.gesetze-im-internet.de/ustg_1980/__13b.html on 3 December 2026.
// UNVERIFIED: the amount paid as the base when the supplier charged foreign VAT by mistake; § 13b Abs. 2 Nr. 2 to 12
// (construction services, gold, scrap); services over more than a year (§ 13b Abs. 3). None of these is covered.

import type { Result } from '../data/result';
import { Checker, type FieldError } from './check';
import { endOfNextMonth, isIsoDate } from './dates';
import { cents, formatDecimal, percentOf, splitGross, type BasisPoints, type Cents, type MoneyLocale } from './money';
import { isPlausibleEuVatId, normalizeVatId } from './taxIds';
import { isEuMemberState, REDUCED_RATE, STANDARD_RATE, ZERO_RATE } from './vat';

/**
 * How the supplier charged VAT: German VAT on the receipt (`domestic`), or none, for the reasons the other values name.
 * The VAT rate is the rate on the receipt for `domestic`, the rate of the tax owed under § 13b for the two reverse-charge
 * treatments, and 0 for `noVat`.
 */
export const EXPENSE_TAX_TREATMENTS = ['domestic', 'euReverseCharge', 'thirdCountry', 'noVat'] as const;
export type ExpenseTaxTreatment = (typeof EXPENSE_TAX_TREATMENTS)[number];

/** The treatments for which the business owes the tax as recipient (§ 13b Abs. 5 UStG) */
export const isReverseCharge = (t: ExpenseTaxTreatment): t is 'euReverseCharge' | 'thirdCountry' => t === 'euReverseCharge' || t === 'thirdCountry';

/** The rates of the tax owed under § 13b: the standard rate, or the reduced one where the receipt needs it */
export const REVERSE_CHARGE_RATES: readonly BasisPoints[] = [STANDARD_RATE, REDUCED_RATE];

export const EXPENSE_LIMITS = {
  supplier: 200,
  reference: 60,
  category: 60,
  note: 500,
  /** 999,999,999.99 €; far above any real expense, a bound for input and file content */
  maxGross: 99_999_999_999,
} as const;

/** What an expense is: the content as the form checks it; the record adds its ID, its creation and its deletion */
export interface ExpenseProfile {
  /** The day the money left the account (YYYY-MM-DD) */
  date: string;
  /** Who was paid; free text */
  supplier: string;
  /** The supplier from the contacts, whose country and VAT ID are checked against the treatment (#32); null when the supplier is only named */
  supplierId: string | null;
  /** The number of the receipt of the supplier; empty when not given */
  reference: string;
  /** What was paid, VAT included; more than 0 */
  gross: Cents;
  taxTreatment: ExpenseTaxTreatment;
  /** The VAT rate on the receipt (`domestic`), the rate of the tax owed under § 13b (19 % or 7 %), 0 for `noVat` */
  vatRate: BasisPoints;
  /** § 13b only: the day the service was performed (its last day); null when the day of the payment stands for it */
  serviceDate: string | null;
  /** § 13b only: the date of the supplier's invoice; null when the day of the payment stands for it */
  invoiceDate: string | null;
  /** Free text, for example "Telefon"; the line of the Anlage EÜR comes with R3 */
  category: string;
  /** An active account of the company the money left; null for cash or a payment kontor does not know */
  accountId: string | null;
  note: string;
}

/* ---------- Draft and checks ---------- */

/** An expense as the form edits it: strings as typed */
export interface ExpenseDraft {
  date: string;
  supplier: string;
  /** The ID of the contact, or '' for none */
  supplierId: string;
  reference: string;
  /** As typed, in the interface language, VAT included */
  gross: string;
  /** '' until the person has chosen: the treatment is never guessed */
  taxTreatment: ExpenseTaxTreatment | '';
  vatRate: BasisPoints;
  /** YYYY-MM-DD or '' */
  serviceDate: string;
  /** YYYY-MM-DD or '' */
  invoiceDate: string;
  category: string;
  /** The ID of the account, or '' for none */
  accountId: string;
  note: string;
}

export type ExpenseField = keyof ExpenseDraft;
export type ExpenseFieldError = FieldError<ExpenseField>;

/** A new expense starts with today, the default account of the company and the standard rate, but without a treatment */
export const emptyExpenseDraft = (today: string, defaultAccountId: string): ExpenseDraft => ({
  date: today,
  supplier: '',
  supplierId: '',
  reference: '',
  gross: '',
  taxTreatment: '',
  vatRate: STANDARD_RATE,
  serviceDate: '',
  invoiceDate: '',
  category: '',
  accountId: defaultAccountId,
  note: '',
});

/** The draft of a saved expense, as the form shows it */
export const draftFromExpense = (p: ExpenseProfile, locale: MoneyLocale): ExpenseDraft => ({
  date: p.date,
  supplier: p.supplier,
  supplierId: p.supplierId ?? '',
  reference: p.reference,
  gross: formatDecimal(p.gross, locale),
  taxTreatment: p.taxTreatment,
  // an expense without VAT has rate 0; a switch to German VAT or § 13b starts at the standard rate
  vatRate: p.taxTreatment === 'noVat' ? STANDARD_RATE : p.vatRate,
  serviceDate: p.serviceDate ?? '',
  invoiceDate: p.invoiceDate ?? '',
  category: p.category,
  accountId: p.accountId ?? '',
  note: p.note,
});

/**
 * Checks an expense draft against the active accounts and the suppliers among the active contacts of the company. Every
 * problem is reported at once, so that the form can show all of them. The rate is kept for German VAT and for § 13b; an
 * expense without VAT gets 0. The day of the service and of the invoice are kept for § 13b only.
 */
export function readExpense(d: ExpenseDraft, locale: MoneyLocale, accounts: readonly string[], suppliers: readonly string[]): Result<ExpenseProfile, ExpenseFieldError[]> {
  const c = new Checker<ExpenseField>();
  if (!isIsoDate(d.date)) c.add('date', 'date');
  const supplier = c.text('supplier', d.supplier, EXPENSE_LIMITS.supplier);
  const supplierId = d.supplierId === '' ? null : d.supplierId;
  if (supplierId !== null && !suppliers.includes(supplierId)) c.add('supplierId', 'supplierRemoved');
  const reference = c.optionalText('reference', d.reference, EXPENSE_LIMITS.reference);
  const gross = c.price('gross', d.gross, locale, EXPENSE_LIMITS.maxGross);
  if (c.passed('gross') && gross === 0) c.add('gross', 'amountNotPositive');
  const treatment = c.chosen('taxTreatment', d.taxTreatment === '' ? null : d.taxTreatment);
  const reverseCharge = treatment !== null && isReverseCharge(treatment);
  if (reverseCharge && !REVERSE_CHARGE_RATES.includes(d.vatRate)) c.add('vatRate', 'reverseChargeRate');
  const optionalDate = (field: 'serviceDate' | 'invoiceDate'): string | null => {
    const v = d[field].trim();
    if (!reverseCharge || v === '') return null;
    if (!isIsoDate(v)) c.add(field, 'date');
    return v;
  };
  const serviceDate = optionalDate('serviceDate');
  const invoiceDate = optionalDate('invoiceDate');
  const accountId = d.accountId === '' ? null : d.accountId;
  if (accountId !== null && !accounts.includes(accountId)) c.add('accountId', 'accountRemoved');
  const category = c.optionalText('category', d.category, EXPENSE_LIMITS.category);
  const note = c.optionalText('note', d.note, EXPENSE_LIMITS.note);
  // `done` runs only when no check failed, so the treatment is chosen
  const taxTreatment = treatment ?? 'noVat';
  const vatRate = taxTreatment === 'noVat' ? ZERO_RATE : d.vatRate;
  return c.done(() => ({ date: d.date, supplier, supplierId, reference, gross, taxTreatment, vatRate, serviceDate, invoiceDate, category, accountId, note }));
}

/* ---------- Amounts ---------- */

type Amounts = Pick<ExpenseProfile, 'gross' | 'taxTreatment' | 'vatRate'>;

/** The German VAT inside the gross amount of an expense; 0 for every treatment without German VAT on the receipt */
export function expenseVat(e: Amounts): Cents {
  return e.taxTreatment === 'domestic' ? splitGross(e.gross, e.vatRate).tax : cents(0);
}

/**
 * The tax the business owes as recipient of the service (§ 13b Abs. 5 UStG): the rate on the amount paid, rounded once in
 * money.ts. 0 for German VAT on the receipt and for no VAT.
 */
export function reverseChargeTax(e: Amounts): Cents {
  return isReverseCharge(e.taxTreatment) ? percentOf(e.gross, e.vatRate) : cents(0);
}

/**
 * The day whose advance return period takes the tax of an expense. German VAT and no VAT: the day of the payment, as kontor
 * counts input tax. For § 13b, with the day of the payment standing in for a day that is not given:
 * - a supplier in another EU state: the day of the service ("mit Ablauf des Voranmeldungszeitraums, in dem die Leistungen
 *   ausgeführt worden sind", § 13b Abs. 1);
 * - a supplier abroad: the day of the invoice, at the latest the end of the month after the service ("mit Ausstellung der
 *   Rechnung, spätestens jedoch mit Ablauf des der Ausführung der Leistung folgenden Kalendermonats", Abs. 2);
 * - paid before the service, for example a yearly fee paid in advance: the day of the payment ("Wird ... das Entgelt ...
 *   vereinnahmt, bevor die Leistung ... ausgeführt worden ist, entsteht insoweit die Steuer mit Ablauf des
 *   Voranmeldungszeitraums, in dem das Entgelt ... vereinnahmt worden ist", Abs. 4 Satz 2), when that is earlier.
 */
export function expenseTaxDate(e: Pick<ExpenseProfile, 'date' | 'taxTreatment' | 'serviceDate' | 'invoiceDate'>): string {
  const paid = e.date;
  if (!isReverseCharge(e.taxTreatment)) return paid;
  const service = e.serviceDate ?? paid;
  const days = e.taxTreatment === 'euReverseCharge' ? [service] : [e.invoiceDate ?? paid, endOfNextMonth(service)];
  if (paid < service) days.push(paid);
  return days.reduce((a, b) => (b < a ? b : a));
}

/** What an expense means for the advance return, for a business with regular VAT or a small business on the day that counts */
export interface ExpenseTaxEffect {
  /** German VAT on the receipt that comes back as input tax (Kz 66); 0 for a small business */
  inputTax: Cents;
  /** The tax owed as recipient under § 13b (Kz 47 or 85) */
  owed: Cents;
  /** The same tax as input tax (Kz 67); 0 for a small business, which may not deduct it */
  owedDeductible: Cents;
  /** A small business that owes tax under § 13b files an advance return for that period (§ 18 Abs. 4a UStG) */
  returnRequired: boolean;
}

export function expenseTaxEffect(e: Amounts, smallBusiness: boolean): ExpenseTaxEffect {
  const owed = reverseChargeTax(e);
  return {
    inputTax: smallBusiness ? cents(0) : expenseVat(e),
    owed,
    owedDeductible: smallBusiness ? cents(0) : owed,
    returnRequired: smallBusiness && owed > 0,
  };
}

/* ---------- Supplier ---------- */

/** What the contact of the supplier says against the treatment; a hint, the person decides from the receipt */
export type ExpenseWarning = 'supplierUnknown' | 'supplierVatId' | 'supplierInGermany' | 'supplierOutsideEu' | 'supplierInEu';

/** The supplier as far as the checks need it: the country of its address or VAT ID (null when unknown) and its VAT ID */
export interface SupplierFacts {
  country: string | null;
  vatId: string;
}

/**
 * The hints for the treatment from the supplier's contact: § 13b Abs. 1 needs a supplier in another EU state, whose VAT ID
 * belongs on its invoice (§ 14a Abs. 1 UStG); § 13b Abs. 2 Nr. 1 a supplier established outside Germany that does not fall
 * under Abs. 1, which kontor reads as one outside the EU.
 */
export function expenseWarnings(e: Pick<ExpenseProfile, 'taxTreatment'>, supplier: SupplierFacts | null): ExpenseWarning[] {
  const country = supplier?.country ?? null;
  if (e.taxTreatment === 'euReverseCharge') {
    if (!supplier) return ['supplierUnknown'];
    const warnings: ExpenseWarning[] = [];
    if (country === 'DE') warnings.push('supplierInGermany');
    else if (country !== null && !isEuMemberState(country)) warnings.push('supplierOutsideEu');
    const vatId = normalizeVatId(supplier.vatId);
    if (!isPlausibleEuVatId(vatId) || vatId.startsWith('DE')) warnings.push('supplierVatId');
    return warnings;
  }
  if (e.taxTreatment === 'thirdCountry' && country !== null) {
    if (country === 'DE') return ['supplierInGermany'];
    if (isEuMemberState(country)) return ['supplierInEu'];
  }
  return [];
}

/* ---------- Lists ---------- */

/** Does the expense match a search text? Supplier, reference, category and note are searched. */
export function expenseMatches(e: Pick<ExpenseProfile, 'supplier' | 'reference' | 'category' | 'note'>, query: string): boolean {
  const q = query.trim().toLocaleLowerCase('de');
  if (!q) return true;
  return [e.supplier, e.reference, e.category, e.note].some((v) => v.toLocaleLowerCase('de').includes(q));
}
