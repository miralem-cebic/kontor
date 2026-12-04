import { beforeEach, describe, expect, it } from 'vitest';
import { buildEur, eurBookingLabel, eurCopyValue, eurTable } from '../../src/app/eur';
import { makeContact, makeExpense, makeInvoice, makePayment, makePayout } from '../../src/data/schema';
import type { DocumentFile, ExpenseFile, InvoiceFile, PaymentFile } from '../../src/data/types';
import type { DocumentId } from '../../src/data/ids';
import type { EurLineId, EurResult } from '../../src/domain/eur';
import { basisPoints, cents } from '../../src/domain/money';
import { usePrefs } from '../../src/store/prefs';
import { sampleCompany, sampleContact, sampleExpense, sampleInvoice, sampleIssued, samplePayout, sampleProfile } from './fixtures';

beforeEach(() => usePrefs.setState({ language: 'de' }));

// regular VAT, accrual, quarterly returns with the permanent extension
const COMPANY = sampleCompany();
const SMALL = sampleCompany({ tax: { ...sampleProfile().tax, vat: { kind: 'smallBusiness' } } });
const smallProfile = sampleProfile({ tax: { ...sampleProfile().tax, vat: { kind: 'smallBusiness' } } });
const ACCOUNT_ID = COMPANY.bank.defaultAccountId;
const LATER = '2027-12-31';

const customer = makeContact(sampleContact());
const apple = makeContact(sampleContact({ name: 'Apple Distribution International', address: { street: 'Hollyhill', postalCode: 'T23', city: 'Cork', country: 'IE' }, vatId: 'IE9700053D' }));
const contacts = new Map([apple, customer].map((c) => [c.id as string, c]));
// 1,062.50 € at 19 % (VAT 201.88 €) and 300.00 € at 7 % (VAT 21.00 €); gross 1,585.38 €, service in October 2026
const issuedInvoice = (small = false): InvoiceFile =>
  ({ ...makeInvoice(customer.id, ACCOUNT_ID, sampleInvoice(), null), issued: sampleIssued('RE-2026-0001', small ? { snapshot: { ...sampleIssued().snapshot, company: smallProfile } } : {}) }) as InvoiceFile;
const docs = (...list: DocumentFile[]): Map<DocumentId, DocumentFile> => new Map(list.map((d) => [d.id, d]));
const none = new Map<string, never>();
const expensesOf = (...list: ExpenseFile[]) => new Map(list.map((e) => [e.id as string, e]));
const paymentsOf = (...list: PaymentFile[]) => new Map(list.map((p) => [p.id as string, p]));
const payout = (over: Parameters<typeof samplePayout>[2] = {}) => makePayout({ ...samplePayout(ACCOUNT_ID, apple.id, over), accountId: ACCOUNT_ID, payerId: apple.id });
const records = (...list: ReturnType<typeof makePayout>[]) => ({ payouts: new Map(list.map((p) => [p.id as string, p])), contacts });
/** The 99 € fee of the Apple Developer Program, reverse charge from an EU supplier (#37) */
const fee = (date: string) => makeExpense({ ...sampleExpense({ date, supplier: 'Apple Distribution International', gross: cents(9_900), taxTreatment: 'euReverseCharge', vatRate: basisPoints(1_900) }), accountId: null, supplierId: null });
const amountOf = (r: EurResult | null, id: EurLineId) => r?.lines.find((l) => l.id === id)?.amount;
const bookingsOf = (r: EurResult | null, id: EurLineId) => r?.lines.find((l) => l.id === id)?.bookings;

describe('buildEur (#34)', () => {
  it('regular VAT: a payment of half the invoice is its net parts in line 15 and its VAT in line 17', () => {
    const inv = issuedInvoice();
    const payment = makePayment(inv.id, { date: '2026-11-03', amount: cents(79_269), accountId: ACCOUNT_ID, note: '' });
    const r = buildEur(COMPANY, docs(inv), paymentsOf(payment), none, 2026, LATER);
    // 531.25 € + 150.00 € net, 100.94 € + 10.50 € VAT
    expect(amountOf(r, 'taxableIncome')).toBe(68_125);
    expect(amountOf(r, 'vatReceived')).toBe(11_144);
    expect(amountOf(r, 'smallBusinessIncome')).toBe(0);
    expect(buildEur(COMPANY, docs(inv), paymentsOf(payment), none, 2027, LATER)?.lines.slice(0, 5).every((l) => l.amount === 0)).toBe(true);
  });

  it('an invoice issued by a small business is line 12 with the whole amount received, whatever the company is today', () => {
    const inv = issuedInvoice(true);
    const payment = makePayment(inv.id, { date: '2026-11-03', amount: cents(50_000), accountId: ACCOUNT_ID, note: '' });
    const r = buildEur(COMPANY, docs(inv), paymentsOf(payment), none, 2026, LATER);
    expect(amountOf(r, 'smallBusinessIncome')).toBe(50_000);
    expect(amountOf(r, 'taxableIncome')).toBe(0);
  });

  it('a payout from an EU platform: line 16 with regular VAT, lines 12 and 13 for a small business; the platform collecting the VAT is a notice', () => {
    expect(amountOf(buildEur(COMPANY, docs(), none, none, 2026, LATER, records(payout())), 'taxFreeIncome')).toBe(123_456);
    const small = buildEur(SMALL, docs(), none, none, 2026, LATER, records(payout()));
    expect(amountOf(small, 'smallBusinessIncome')).toBe(123_456);
    expect(amountOf(small, 'smallBusinessNotTaxable')).toBe(123_456);
    expect(buildEur(COMPANY, docs(), none, none, 2026, LATER, records(payout({ taxTreatment: 'platformCollectsVat' })))?.notices).toEqual([{ code: 'payoutPlatformVat', count: 1, amount: 123_456 }]);
  });

  it('the input tax of a domestic expense paid with regular VAT is line 58; none for a small business, none for § 13b', () => {
    const telekom = makeExpense({ ...sampleExpense(), accountId: null, supplierId: null });
    expect(amountOf(buildEur(COMPANY, docs(), none, expensesOf(telekom, fee('2026-10-16')), 2026, LATER), 'inputTaxPaid')).toBe(798);
    expect(amountOf(buildEur(SMALL, docs(), none, expensesOf(telekom), 2026, LATER), 'inputTaxPaid')).toBe(0);
  });

  it('#37, regular VAT with the 99 € fee: the tax owed and its input tax cancel out, so it brings no VAT line', () => {
    const r = buildEur(COMPANY, docs(), none, expensesOf(fee('2026-08-16')), 2026, LATER);
    expect(r?.lines.every((l) => l.amount === 0)).toBe(true);
  });

  it('#37, small business with the 99 € fee: the 18.81 € of its § 13b return are line 59, in the year the return is due', () => {
    // Q3 is due on 12 October 2026 (10 October is a Saturday)
    const q3 = buildEur(SMALL, docs(), none, expensesOf(fee('2026-08-16')), 2026, LATER);
    expect(bookingsOf(q3, 'vatPaid')).toEqual([{ kind: 'return', id: '2026-Q3', amount: 1_881 }]);
    // Q4 is due on 11 January 2027 (10 January is a Sunday): past the ten days, so the payment counts in 2027
    const q4 = expensesOf(fee('2026-11-16'));
    expect(amountOf(buildEur(SMALL, docs(), none, q4, 2026, LATER), 'vatPaid')).toBe(0);
    expect(amountOf(buildEur(SMALL, docs(), none, q4, 2027, LATER), 'vatPaid')).toBe(1_881);
    // a period that has not ended is no return yet
    expect(amountOf(buildEur(SMALL, docs(), none, expensesOf(fee('2026-08-16')), 2026, '2026-09-29'), 'vatPaid')).toBe(0);
  });

  it('regular VAT: the prepayment of Q4 with the permanent extension is due on 10 February and counts in the next year', () => {
    const inv = issuedInvoice();
    expect(amountOf(buildEur(COMPANY, docs(inv), none, none, 2026, LATER), 'vatPaid')).toBe(0);
    expect(bookingsOf(buildEur(COMPANY, docs(inv), none, none, 2027, LATER), 'vatPaid')).toEqual([{ kind: 'return', id: '2026-Q4', amount: 22_288 }]);
  });

  it('is null without a company', () => {
    expect(buildEur(null, docs(), none, none, 2026, LATER)).toBeNull();
  });
});

describe('the bookings, the values to copy and the CSV', () => {
  it('names the payment by its invoice and day, the payout by its payer, the expense by its supplier, the return by its period', () => {
    const inv = issuedInvoice();
    const payment = makePayment(inv.id, { date: '2026-11-03', amount: cents(1_000), accountId: ACCOUNT_ID, note: '' });
    const p = payout();
    const exp = makeExpense({ ...sampleExpense(), accountId: null, supplierId: null });
    const src = { documents: docs(inv), expenses: expensesOf(exp), payouts: records(p).payouts, contacts, payments: paymentsOf(payment) };
    expect(eurBookingLabel({ kind: 'payment', id: payment.id, amount: cents(1) }, src)).toBe('RE-2026-0001, 2026-11-03');
    expect(eurBookingLabel({ kind: 'payout', id: p.id, amount: cents(1) }, src)).toBe('Apple Distribution International, 2026-11-03');
    expect(eurBookingLabel({ kind: 'expense', id: exp.id, amount: cents(1) }, src)).toBe('Telekom, 2026-10-28');
    expect(eurBookingLabel({ kind: 'return', id: '2026-Q3', amount: cents(1) }, src)).toBe('2026-Q3');
  });

  it('copies euros and cents with a decimal comma', () => {
    expect(eurCopyValue(cents(123_456))).toBe('1234,56');
    expect(eurCopyValue(cents(-5))).toBe('-0,05');
  });

  it('the CSV has the lines of the VAT status with their row and number, and says that it is a filling aid', () => {
    const r = buildEur(SMALL, docs(), none, none, 2026, LATER, records(payout()))!;
    const table = eurTable(r, true);
    expect(table.header).toEqual(['Zeile', 'Kz', 'Bezeichnung', 'Betrag']);
    expect(table.rows.map((row) => row[1])).toEqual(['111', '119', '186', '']);
    expect(table.rows.at(-1)?.[2]).toBe('Ausfüllhilfe und Schätzung, keine Steuerberatung.');
  });
});
