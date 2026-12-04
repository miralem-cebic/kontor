import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { basisPoints, cents, percentOf, splitGross } from '../../src/domain/money';
import {
  draftFromExpense,
  emptyExpenseDraft,
  EXPENSE_LIMITS,
  EXPENSE_TAX_TREATMENTS,
  expenseMatches,
  expenseTaxDate,
  expenseTaxEffect,
  expenseVat,
  expenseWarnings,
  readExpense,
  reverseChargeTax,
  type ExpenseDraft,
  type ExpenseProfile,
} from '../../src/domain/expense';
import { REDUCED_RATE, STANDARD_RATE, ZERO_RATE } from '../../src/domain/vat';
import { fcParams } from './fixtures';

const TODAY = '2026-11-06';
const ACCOUNTS = ['account-bank', 'account-paypal'];
const SUPPLIERS = ['contact-apple', 'contact-telekom'];

/** A draft that passes every check against ACCOUNTS */
const draft = (over: Partial<ExpenseDraft> = {}): ExpenseDraft => ({
  date: '2026-10-28',
  supplier: 'Büro Schmidt GmbH',
  supplierId: '',
  reference: 'R-4711',
  gross: '119,00',
  taxTreatment: 'domestic',
  vatRate: STANDARD_RATE,
  serviceDate: '',
  invoiceDate: '',
  category: 'Büromaterial',
  accountId: 'account-bank',
  note: 'Toner',
  ...over,
});

const check = (d: ExpenseDraft, locale: 'de' | 'en' = 'de') => readExpense(d, locale, ACCOUNTS, SUPPLIERS);

/** The problems of a failed check as "field:problem", in the order they are reported */
function problems(d: ExpenseDraft, locale: 'de' | 'en' = 'de'): string[] {
  const r = check(d, locale);
  if (r.ok) return [];
  return r.error.map((e) => `${e.field}:${e.problem}`);
}

describe('readExpense', () => {
  it('reads a complete domestic expense with its amount in cents', () => {
    const r = check(draft());
    expect(r).toEqual({
      ok: true,
      value: {
        date: '2026-10-28',
        supplier: 'Büro Schmidt GmbH',
        supplierId: null,
        reference: 'R-4711',
        gross: 11_900,
        taxTreatment: 'domestic',
        vatRate: 1_900,
        serviceDate: null,
        invoiceDate: null,
        category: 'Büromaterial',
        accountId: 'account-bank',
        note: 'Toner',
      },
    });
  });

  it('reads the amount in the language of the form', () => {
    const r = readExpense(draft({ gross: '119.00' }), 'en', ACCOUNTS, SUPPLIERS);
    expect(r.ok && r.value.gross).toBe(11_900);
  });

  it('asks for the date, the supplier and the amount', () => {
    expect(problems(draft({ date: '', supplier: '', gross: '' }))).toEqual(['date:date', 'supplier:required', 'gross:required']);
  });

  it('refuses an amount of 0, a negative amount and text that is not a number', () => {
    expect(problems(draft({ gross: '0,00' }))).toEqual(['gross:amountNotPositive']);
    expect(problems(draft({ gross: '-5,00' }))).toEqual(['gross:priceNegative']);
    expect(problems(draft({ gross: 'abc' }))).toEqual(['gross:price']);
  });

  it('refuses an amount above the largest one a file may hold', () => {
    expect(problems(draft({ gross: '100000000000,00' }))).toEqual(['gross:price']);
  });

  it('refuses an account that was removed, and takes no account when none is chosen', () => {
    expect(problems(draft({ accountId: 'account-gone' }))).toEqual(['accountId:accountRemoved']);
    const r = check(draft({ accountId: '' }));
    expect(r.ok && r.value.accountId).toBe(null);
  });

  it('keeps the rate of a domestic expense, the reduced rate included', () => {
    const r = check(draft({ vatRate: REDUCED_RATE, gross: '107,00' }));
    expect(r.ok && r.value.vatRate).toBe(700);
  });

  it('has no VAT rate for an expense without any VAT, whatever the draft says', () => {
    const r = check(draft({ taxTreatment: 'noVat', vatRate: STANDARD_RATE }));
    expect(r.ok && r.value.vatRate).toBe(0);
  });

  it('asks for the treatment: it is never chosen for the person (#32)', () => {
    expect(problems(draft({ taxTreatment: '' }))).toEqual(['taxTreatment:required']);
  });

  it('keeps the rate of the tax owed under § 13b, 19 % or 7 %, and refuses the zero rate there (#32)', () => {
    for (const taxTreatment of ['euReverseCharge', 'thirdCountry'] as const) {
      expect(check(draft({ taxTreatment, vatRate: STANDARD_RATE })), taxTreatment).toMatchObject({ ok: true, value: { vatRate: 1_900 } });
      expect(check(draft({ taxTreatment, vatRate: REDUCED_RATE })), taxTreatment).toMatchObject({ ok: true, value: { vatRate: 700 } });
      expect(problems(draft({ taxTreatment, vatRate: ZERO_RATE })), taxTreatment).toEqual(['vatRate:reverseChargeRate']);
    }
  });

  it('keeps the day of the service and of the invoice for § 13b only; empty means the day of the payment (#32)', () => {
    const rc = check(draft({ taxTreatment: 'thirdCountry', serviceDate: '2026-09-20', invoiceDate: '2026-10-05' }));
    expect(rc).toMatchObject({ ok: true, value: { serviceDate: '2026-09-20', invoiceDate: '2026-10-05' } });
    expect(check(draft({ taxTreatment: 'euReverseCharge' }))).toMatchObject({ ok: true, value: { serviceDate: null, invoiceDate: null } });
    // a domestic expense counts by the day of the payment, so the two days are not kept
    expect(check(draft({ serviceDate: '2026-09-20', invoiceDate: '2026-10-05' }))).toMatchObject({ ok: true, value: { serviceDate: null, invoiceDate: null } });
    expect(problems(draft({ taxTreatment: 'euReverseCharge', serviceDate: '2026-02-30', invoiceDate: 'gestern' }))).toEqual(['serviceDate:date', 'invoiceDate:date']);
  });

  it('keeps the contact of the supplier, refuses one that is gone, and takes none when none is chosen (#32)', () => {
    expect(check(draft({ supplierId: 'contact-apple' }))).toMatchObject({ ok: true, value: { supplierId: 'contact-apple' } });
    expect(problems(draft({ supplierId: 'contact-gone' }))).toEqual(['supplierId:supplierRemoved']);
  });

  it('refuses a text that is longer than its limit', () => {
    expect(problems(draft({ supplier: 'x'.repeat(EXPENSE_LIMITS.supplier + 1) }))).toEqual(['supplier:tooLong']);
  });

  it('allows the reference, the category and the note to stay empty', () => {
    const r = check(draft({ reference: '', category: '', note: '' }));
    expect(r.ok && [r.value.reference, r.value.category, r.value.note]).toEqual(['', '', '']);
  });
});

describe('expenseVat', () => {
  it('is the VAT inside the gross amount of a domestic expense', () => {
    expect(expenseVat({ gross: cents(11_900), taxTreatment: 'domestic', vatRate: basisPoints(1_900) })).toBe(1_900);
    expect(expenseVat({ gross: cents(10_700), taxTreatment: 'domestic', vatRate: basisPoints(700) })).toBe(700);
  });

  it('is 0 for a domestic expense at the zero rate and for every expense without German VAT', () => {
    expect(expenseVat({ gross: cents(5_000), taxTreatment: 'domestic', vatRate: ZERO_RATE })).toBe(0);
    expect(expenseVat({ gross: cents(11_900), taxTreatment: 'euReverseCharge', vatRate: ZERO_RATE })).toBe(0);
    expect(expenseVat({ gross: cents(11_900), taxTreatment: 'noVat', vatRate: ZERO_RATE })).toBe(0);
  });
});

/** An expense of the 99 € fee of the Apple Developer Program, the example of #30 */
const fee = (over: Partial<ExpenseProfile> = {}): ExpenseProfile => ({
  date: '2026-10-16',
  supplier: 'Apple Distribution International',
  supplierId: null,
  reference: '',
  gross: cents(9_900),
  taxTreatment: 'euReverseCharge',
  vatRate: STANDARD_RATE,
  serviceDate: null,
  invoiceDate: null,
  category: 'Software',
  accountId: null,
  note: '',
  ...over,
});

describe('reverseChargeTax (§ 13b Abs. 5 UStG, #32)', () => {
  it('is the rate on the amount paid: 99.00 € at 19 % gives 18.81 €, at 7 % 6.93 €', () => {
    expect(reverseChargeTax(fee())).toBe(1_881);
    expect(reverseChargeTax(fee({ vatRate: REDUCED_RATE }))).toBe(693);
    expect(reverseChargeTax(fee({ taxTreatment: 'thirdCountry', gross: cents(5_000) }))).toBe(950);
  });

  it('is 0 where the recipient owes no tax: German VAT on the receipt, or no VAT', () => {
    expect(reverseChargeTax(fee({ taxTreatment: 'domestic' }))).toBe(0);
    expect(reverseChargeTax(fee({ taxTreatment: 'noVat', vatRate: ZERO_RATE }))).toBe(0);
  });

  it('is whole cents, and the amount paid and the tax add up to a gross amount that splits back into them', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: EXPENSE_LIMITS.maxGross }), fc.constantFrom(STANDARD_RATE, REDUCED_RATE), fc.constantFrom('euReverseCharge' as const, 'thirdCountry' as const), (amount, vatRate, taxTreatment) => {
        const tax = reverseChargeTax(fee({ gross: cents(amount), vatRate, taxTreatment }));
        expect(Number.isInteger(tax)).toBe(true);
        expect(tax).toBe(percentOf(cents(amount), vatRate));
        expect(splitGross(cents(amount + tax), vatRate)).toEqual({ net: amount, tax });
      }),
      fcParams,
    );
  });
});

describe('expenseTaxDate: the day whose period takes the tax (§ 13b Abs. 1, 2 and 4 UStG, #32)', () => {
  it('is the day of the payment for an expense with German VAT or without VAT, whatever else is given', () => {
    expect(expenseTaxDate(fee({ taxTreatment: 'domestic', serviceDate: '2026-09-01', invoiceDate: '2026-09-02' }))).toBe('2026-10-16');
    expect(expenseTaxDate(fee({ taxTreatment: 'noVat' }))).toBe('2026-10-16');
  });

  it('is the day of the payment when neither the day of the service nor of the invoice is given', () => {
    expect(expenseTaxDate(fee())).toBe('2026-10-16');
    expect(expenseTaxDate(fee({ taxTreatment: 'thirdCountry' }))).toBe('2026-10-16');
  });

  // scenario 16 of #37: performed on 20 September, invoice of 5 October, paid on 20 November
  it('EU supplier: the period of the service (Abs. 1), not the one of the invoice or the payment', () => {
    expect(expenseTaxDate(fee({ date: '2026-11-20', serviceDate: '2026-09-20', invoiceDate: '2026-10-05' }))).toBe('2026-09-20');
  });

  it('supplier abroad: the day of the invoice, at the latest the end of the month after the service (Abs. 2)', () => {
    const abroad = (invoiceDate: string) => fee({ taxTreatment: 'thirdCountry', date: '2026-11-20', serviceDate: '2026-09-20', invoiceDate });
    expect(expenseTaxDate(abroad('2026-10-05'))).toBe('2026-10-05');
    expect(expenseTaxDate(abroad('2026-11-15'))).toBe('2026-10-31');
    // an invoice before the service
    expect(expenseTaxDate(abroad('2026-09-01'))).toBe('2026-09-01');
  });

  it('paid before the service (a yearly fee paid in advance): the period of the payment (Abs. 4 Satz 2)', () => {
    expect(expenseTaxDate(fee({ date: '2026-01-15', serviceDate: '2026-12-31' }))).toBe('2026-01-15');
    expect(expenseTaxDate(fee({ taxTreatment: 'thirdCountry', date: '2026-01-15', serviceDate: '2026-12-31', invoiceDate: '2026-01-20' }))).toBe('2026-01-15');
  });
});

describe('expenseTaxEffect: each treatment for a business with regular VAT and for a small business (#32)', () => {
  const domestic = fee({ taxTreatment: 'domestic', gross: cents(11_900) });
  const cases = [
    { expense: domestic, small: false, effect: { inputTax: 1_900, owed: 0, owedDeductible: 0, returnRequired: false } },
    { expense: domestic, small: true, effect: { inputTax: 0, owed: 0, owedDeductible: 0, returnRequired: false } },
    { expense: fee(), small: false, effect: { inputTax: 0, owed: 1_881, owedDeductible: 1_881, returnRequired: false } },
    { expense: fee(), small: true, effect: { inputTax: 0, owed: 1_881, owedDeductible: 0, returnRequired: true } },
    { expense: fee({ taxTreatment: 'thirdCountry' }), small: false, effect: { inputTax: 0, owed: 1_881, owedDeductible: 1_881, returnRequired: false } },
    { expense: fee({ taxTreatment: 'thirdCountry' }), small: true, effect: { inputTax: 0, owed: 1_881, owedDeductible: 0, returnRequired: true } },
    { expense: fee({ taxTreatment: 'noVat', vatRate: ZERO_RATE }), small: false, effect: { inputTax: 0, owed: 0, owedDeductible: 0, returnRequired: false } },
    { expense: fee({ taxTreatment: 'noVat', vatRate: ZERO_RATE }), small: true, effect: { inputTax: 0, owed: 0, owedDeductible: 0, returnRequired: false } },
  ];

  it('covers every treatment', () => {
    expect(new Set(cases.map((c) => c.expense.taxTreatment))).toEqual(new Set(EXPENSE_TAX_TREATMENTS));
  });

  for (const c of cases) {
    it(`${c.expense.taxTreatment}, ${c.small ? 'small business' : 'regular VAT'}`, () => {
      expect(expenseTaxEffect(c.expense, c.small)).toEqual(c.effect);
    });
  }
});

describe('expenseWarnings: what the contact of the supplier says against the treatment (#32)', () => {
  const ie = { country: 'IE', vatId: 'IE9700053D' };

  it('none for an EU supplier with a VAT ID of its state, and none for a treatment without § 13b', () => {
    expect(expenseWarnings({ taxTreatment: 'euReverseCharge' }, ie)).toEqual([]);
    expect(expenseWarnings({ taxTreatment: 'domestic' }, null)).toEqual([]);
    expect(expenseWarnings({ taxTreatment: 'noVat' }, { country: 'US', vatId: '' })).toEqual([]);
  });

  it('EU supplier: asks for the contact, and for its VAT ID of another EU state', () => {
    expect(expenseWarnings({ taxTreatment: 'euReverseCharge' }, null)).toEqual(['supplierUnknown']);
    expect(expenseWarnings({ taxTreatment: 'euReverseCharge' }, { country: 'IE', vatId: '' })).toEqual(['supplierVatId']);
    expect(expenseWarnings({ taxTreatment: 'euReverseCharge' }, { country: 'IE', vatId: 'GB123456789' })).toEqual(['supplierVatId']);
  });

  it('EU supplier: a supplier in Germany or outside the EU does not fit', () => {
    expect(expenseWarnings({ taxTreatment: 'euReverseCharge' }, { country: 'DE', vatId: 'DE123456789' })).toEqual(['supplierInGermany', 'supplierVatId']);
    expect(expenseWarnings({ taxTreatment: 'euReverseCharge' }, { country: 'US', vatId: '' })).toEqual(['supplierOutsideEu', 'supplierVatId']);
  });

  it('supplier abroad: a supplier in the EU or in Germany does not fit; an unknown country says nothing', () => {
    expect(expenseWarnings({ taxTreatment: 'thirdCountry' }, { country: 'US', vatId: '' })).toEqual([]);
    expect(expenseWarnings({ taxTreatment: 'thirdCountry' }, ie)).toEqual(['supplierInEu']);
    expect(expenseWarnings({ taxTreatment: 'thirdCountry' }, { country: 'DE', vatId: '' })).toEqual(['supplierInGermany']);
    expect(expenseWarnings({ taxTreatment: 'thirdCountry' }, { country: null, vatId: '' })).toEqual([]);
    expect(expenseWarnings({ taxTreatment: 'thirdCountry' }, null)).toEqual([]);
  });
});

describe('expenseMatches', () => {
  const expense: ExpenseProfile = {
    date: '2026-10-28',
    supplier: 'Büro Schmidt GmbH',
    supplierId: null,
    reference: 'R-4711',
    gross: cents(11_900),
    taxTreatment: 'domestic',
    vatRate: basisPoints(1_900),
    serviceDate: null,
    invoiceDate: null,
    category: 'Büromaterial',
    accountId: null,
    note: 'Toner für den Drucker',
  };

  it('matches everything for an empty search', () => {
    expect(expenseMatches(expense, '   ')).toBe(true);
  });

  it('searches supplier, reference, category and note, without case', () => {
    expect(expenseMatches(expense, 'schmidt')).toBe(true);
    expect(expenseMatches(expense, 'r-47')).toBe(true);
    expect(expenseMatches(expense, 'BÜROMATERIAL')).toBe(true);
    expect(expenseMatches(expense, 'drucker')).toBe(true);
    expect(expenseMatches(expense, 'Telekom')).toBe(false);
  });
});

describe('draft', () => {
  it('starts with today, the company default account, the standard rate and no treatment: the person chooses it (#32)', () => {
    const d = emptyExpenseDraft(TODAY, 'account-bank');
    expect(d).toMatchObject({ date: TODAY, gross: '', taxTreatment: '', vatRate: STANDARD_RATE, accountId: 'account-bank', supplierId: '', serviceDate: '', invoiceDate: '' });
  });

  it('reads back the same expense that it was made from', () => {
    const profile: ExpenseProfile = {
      date: '2026-10-28',
      supplier: 'Telekom',
      supplierId: 'contact-telekom',
      reference: '',
      gross: cents(4_999),
      taxTreatment: 'domestic',
      vatRate: basisPoints(1_900),
      serviceDate: null,
      invoiceDate: null,
      category: 'Telefon',
      accountId: 'account-paypal',
      note: '',
    };
    expect(readExpense(draftFromExpense(profile, 'de'), 'de', ACCOUNTS, SUPPLIERS)).toEqual({ ok: true, value: profile });
    const abroad: ExpenseProfile = { ...fee({ taxTreatment: 'thirdCountry', vatRate: REDUCED_RATE, serviceDate: '2026-09-20', invoiceDate: '2026-10-05', supplierId: 'contact-apple' }) };
    expect(readExpense(draftFromExpense(abroad, 'de'), 'de', ACCOUNTS, SUPPLIERS)).toEqual({ ok: true, value: abroad });
  });

  it('a saved expense without German VAT or § 13b tax shows the standard rate, so a switch to one of them starts there', () => {
    expect(draftFromExpense(fee({ taxTreatment: 'noVat', vatRate: ZERO_RATE }), 'de').vatRate).toBe(STANDARD_RATE);
  });
});
