import { describe, expect, it } from 'vitest';
import { cents, type Cents } from '../../src/domain/money';
import { eur, returnPaymentYear, type EurInput, type EurLineId, type EurResult } from '../../src/domain/eur';
import { taxParams } from '../../src/domain/tax/params';
import { EUR_FORM_2026 } from '../fixtures/vat/eur-form-2026';

// The lines of the Anlage EÜR that kontor fills (#34). The worked examples are those of #37 (the iOS developer of the epic #30):
// the 99 € fee of an EU supplier for a business with regular VAT and for a small business, payouts from an EU platform. The
// rules come from the official instructions of the form 2026 (tests/fixtures/vat/eur-form-2026.ts).

const none: Omit<EurInput, 'year'> = { invoices: [], payments: [], payouts: [], expenses: [], returns: [] };
const run = (over: Partial<EurInput>): EurResult => eur({ year: 2026, ...none, ...over });
const line = (r: EurResult, id: EurLineId) => r.lines.find((l) => l.id === id);
const amountOf = (r: EurResult, id: EurLineId): number => line(r, id)?.amount ?? NaN;
const sumOf = (xs: readonly { amount: Cents }[]): number => xs.reduce((s, x) => s + x.amount, 0);

describe.each([2026, 2027])('the lines of %i against the official form of 2026 (Anlage EÜR)', (year) => {
  const lines = taxParams(year).eur.lines;

  it.each(Object.entries(lines))('%s is in its line with its Kennzahl', (_id, { zeile, kz }) => {
    expect(EUR_FORM_2026.find((l) => l.kz === kz)?.zeile).toBe(zeile);
  });

  it('every line of the form that kontor fills is in the parameters once', () => {
    const kz = Object.values(lines).map((l) => l.kz);
    expect(new Set(kz).size).toBe(kz.length);
    expect([...kz].sort()).toEqual(EUR_FORM_2026.map((l) => l.kz).sort());
  });
});

describe('income: the day the money arrived (§ 11 Abs. 1 EStG), in the line of its VAT', () => {
  // an invoice of 1,000.00 € net at 19 %, paid in two parts
  const invoice = { id: 'inv-1', smallBusiness: false, notTaxable: false, parts: [{ line: 'taxable' as const, net: cents(100_000), tax: cents(19_000) }] };
  const payments = [
    { id: 'p1', invoiceId: 'inv-1', date: '2026-03-01', amount: cents(33_333) },
    { id: 'p2', invoiceId: 'inv-1', date: '2026-04-01', amount: cents(85_667) },
  ];

  it('regular VAT: the net part in line 15 (Kz 112), the VAT in line 17 (Kz 140); the parts of the payments add up to the invoice', () => {
    const r = run({ invoices: [invoice], payments });
    expect(amountOf(r, 'taxableIncome')).toBe(100_000);
    expect(amountOf(r, 'vatReceived')).toBe(19_000);
    expect(sumOf(line(r, 'taxableIncome')!.bookings)).toBe(100_000);
    expect(line(r, 'taxableIncome')!.bookings.map((b) => b.id)).toEqual(['p1', 'p2']);
  });

  it('counts only the payments of the year', () => {
    const r = run({ invoices: [invoice], payments: [payments[0]!, { ...payments[1]!, date: '2027-01-02' }] });
    expect(amountOf(r, 'taxableIncome') + amountOf(r, 'vatReceived')).toBe(33_333);
  });

  it('regular VAT: an invoice without German VAT (reverse charge, place of supply abroad, intra-community supply) goes to line 16 (Kz 103)', () => {
    const rc = { id: 'inv-2', smallBusiness: false, notTaxable: true, parts: [{ line: 'taxFree' as const, net: cents(50_000), tax: cents(0) }] };
    const r = run({ invoices: [rc], payments: [{ id: 'p3', invoiceId: 'inv-2', date: '2026-05-01', amount: cents(50_000) }] });
    expect(amountOf(r, 'taxFreeIncome')).toBe(50_000);
    expect(amountOf(r, 'taxableIncome')).toBe(0);
  });

  it('small business: the whole amount received in line 12 (Kz 111), and a service not taxable in Germany in line 13 (Kz 119) too', () => {
    const small = { id: 'inv-3', smallBusiness: true, notTaxable: false, parts: [{ line: 'taxable' as const, net: cents(40_000), tax: cents(0) }] };
    const abroad = { id: 'inv-4', smallBusiness: true, notTaxable: true, parts: [{ line: 'taxFree' as const, net: cents(10_000), tax: cents(0) }] };
    const r = run({
      invoices: [small, abroad],
      payments: [
        { id: 'p4', invoiceId: 'inv-3', date: '2026-02-01', amount: cents(40_000) },
        { id: 'p5', invoiceId: 'inv-4', date: '2026-02-02', amount: cents(10_000) },
      ],
    });
    expect(amountOf(r, 'smallBusinessIncome')).toBe(50_000);
    expect(amountOf(r, 'smallBusinessNotTaxable')).toBe(10_000);
    expect(amountOf(r, 'taxableIncome') + amountOf(r, 'taxFreeIncome') + amountOf(r, 'vatReceived')).toBe(0);
  });

  it('payouts (#31): a payer in another EU state is line 16 with regular VAT, lines 12 and 13 for a small business; a German payer lines 15 and 17', () => {
    const r = run({
      payouts: [
        { id: 'eu', date: '2026-10-05', amount: cents(123_456), net: cents(123_456), vat: cents(0), line: 'taxFree' },
        { id: 'de', date: '2026-10-06', amount: cents(11_900), net: cents(10_000), vat: cents(1_900), line: 'taxable' },
        { id: 'eu-small', date: '2026-03-05', amount: cents(5_000), net: cents(5_000), vat: cents(0), line: 'smallBusinessNotTaxable' },
        { id: 'small', date: '2026-03-06', amount: cents(2_000), net: cents(2_000), vat: cents(0), line: 'smallBusiness' },
      ],
    });
    expect(amountOf(r, 'taxFreeIncome')).toBe(123_456);
    expect(amountOf(r, 'taxableIncome')).toBe(10_000);
    expect(amountOf(r, 'vatReceived')).toBe(1_900);
    expect(amountOf(r, 'smallBusinessIncome')).toBe(7_000);
    expect(amountOf(r, 'smallBusinessNotTaxable')).toBe(5_000);
    expect(line(r, 'smallBusinessIncome')!.bookings).toEqual([
      { kind: 'payout', id: 'eu-small', amount: 5_000 },
      { kind: 'payout', id: 'small', amount: 2_000 },
    ]);
  });

  it('a payout where the platform collects the VAT is in no line and becomes a notice (#30, open question 1)', () => {
    const r = run({ payouts: [{ id: 'x', date: '2026-04-01', amount: cents(7_000), net: cents(7_000), vat: cents(0), line: 'unplaced' }] });
    expect(r.lines.every((l) => l.amount === 0)).toBe(true);
    expect(r.notices).toEqual([{ code: 'payoutPlatformVat', count: 1, amount: 7_000 }]);
  });
});

describe('expenses: the input tax paid (line 58, Kz 185) and the VAT paid to the tax office (line 59, Kz 186)', () => {
  it('the deductible input tax of the expenses paid in the year', () => {
    const r = run({
      expenses: [
        { id: 'e1', date: '2026-01-15', inputTax: cents(1_900) },
        { id: 'e2', date: '2026-12-31', inputTax: cents(700) },
        { id: 'e3', date: '2027-01-01', inputTax: cents(1_000) },
        { id: 'e4', date: '2026-06-01', inputTax: cents(0) },
      ],
    });
    expect(amountOf(r, 'inputTaxPaid')).toBe(2_600);
    expect(line(r, 'inputTaxPaid')!.bookings.map((b) => b.id)).toEqual(['e1', 'e2']);
  });

  // #37, 99 € fee of an EU supplier: with regular VAT the tax owed and the input tax cancel in the return (Kz 83 = 0), so the
  // EÜR has no VAT line for it: "In Eingangsrechnungen ... aus Leistungen im Sinne des § 13b UStG sind keine Vorsteuerbeträge enthalten"
  it('regular VAT, the 99 € fee with § 13b: no input tax paid, and a return of 0 is no payment', () => {
    const r = run({ expenses: [{ id: 'fee', date: '2026-10-16', inputTax: cents(0) }], returns: [{ id: '2026-10', periodYear: 2026, dueDate: '2026-11-10', prepayment: cents(0) }] });
    expect(amountOf(r, 'inputTaxPaid')).toBe(0);
    expect(amountOf(r, 'vatPaid')).toBe(0);
    expect(line(r, 'vatPaid')!.bookings).toEqual([]);
  });

  // the small business pays the 18.81 € of its § 13b return to the tax office: line 59 ("aufgrund der Umsatzsteuervoranmeldungen ... an das Finanzamt gezahlte ... Umsatzsteuer")
  it('small business, the same fee: the 18.81 € of its § 13b return are VAT paid to the tax office (Kz 186)', () => {
    const r = run({ returns: [{ id: '2026-10', periodYear: 2026, dueDate: '2026-11-10', prepayment: cents(1_881) }] });
    expect(amountOf(r, 'vatPaid')).toBe(1_881);
    expect(line(r, 'vatPaid')!.bookings).toEqual([{ kind: 'return', id: '2026-10', amount: 1_881 }]);
  });

  it('a surplus of a return is VAT refunded by the tax office (line 18, Kz 141)', () => {
    const r = run({ returns: [{ id: '2026-Q2', periodYear: 2026, dueDate: '2026-07-10', prepayment: cents(-5_000) }] });
    expect(amountOf(r, 'vatRefunded')).toBe(5_000);
    expect(amountOf(r, 'vatPaid')).toBe(0);
  });

  it('a return of the previous year due in the first ten days of the year counts in the previous year (§ 11 EStG)', () => {
    const r = run({
      returns: [
        { id: '2025-12', periodYear: 2025, dueDate: '2026-01-10', prepayment: cents(1_000) },
        { id: '2025-Q4', periodYear: 2025, dueDate: '2026-02-10', prepayment: cents(2_000) },
        { id: '2026-12', periodYear: 2026, dueDate: '2027-01-11', prepayment: cents(4_000) },
        { id: '2026-11', periodYear: 2026, dueDate: '2027-01-08', prepayment: cents(8_000) },
      ],
    });
    expect(line(r, 'vatPaid')!.bookings.map((b) => b.id)).toEqual(['2025-Q4', '2026-11']);
    expect(amountOf(r, 'vatPaid')).toBe(10_000);
  });
});

describe('returnPaymentYear: the year of a payment to or from the tax office, with the short period of § 11 EStG', () => {
  it.each([
    // due on 10 January: the previous year (the example of the instructions of line 59)
    [2025, '2026-01-10', 2025],
    // a due date moved past the tenth by a weekend (10 January 2027 is a Sunday) is not "within 10 days": the year of the payment
    [2026, '2027-01-11', 2027],
    // the permanent extension moves the last period of the year to February
    [2026, '2027-02-10', 2027],
    // due in its own year
    [2026, '2026-10-12', 2026],
  ])('period of %i, due %s: %i', (periodYear, dueDate, expected) => {
    expect(returnPaymentYear({ periodYear, dueDate }, taxParams(periodYear).eur.shortPeriodDays)).toBe(expected);
  });
});

describe('every line traces back to its bookings', () => {
  it('the amounts of the bookings add up to each line', () => {
    const r = run({
      invoices: [{ id: 'i', smallBusiness: false, notTaxable: false, parts: [{ line: 'taxable', net: cents(10_000), tax: cents(1_900) }, { line: 'taxFree', net: cents(3_333), tax: cents(0) }] }],
      payments: [
        { id: 'a', invoiceId: 'i', date: '2026-01-01', amount: cents(5_000) },
        { id: 'b', invoiceId: 'i', date: '2026-02-01', amount: cents(10_233) },
      ],
      expenses: [{ id: 'e', date: '2026-01-01', inputTax: cents(100) }],
      returns: [{ id: 'r', periodYear: 2026, dueDate: '2026-02-10', prepayment: cents(300) }],
    });
    for (const l of r.lines) expect(sumOf(l.bookings), l.id).toBe(l.amount);
    expect(amountOf(r, 'taxableIncome') + amountOf(r, 'vatReceived') + amountOf(r, 'taxFreeIncome')).toBe(15_233);
  });
});
